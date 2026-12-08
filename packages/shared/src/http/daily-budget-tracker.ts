import type { Logger } from 'pino';
import type { Clock } from './clock.js';
import {
  type DailyBudgetState,
  type DailyBudgetUsage,
  describeDailyBudgetUsage,
  takeFromDailyBudget,
  utcDayKey,
} from './daily-budget.js';
import { HttpDailyBudgetExhaustedError } from './http-errors.js';

/**
 * Cross-process persistence hooks for one host's daily budget. The client itself stores nothing:
 * the caller seeds what earlier processes consumed today and records each new consumption (M1-06
 * sums today's `ingest_runs` request counts and writes progress rows).
 */
export interface DailyBudgetPersistence {
  /** Requests already consumed on the current UTC day (as of client creation). Default 0. Applies to that day only. */
  readonly consumedToday?: number | undefined;
  /**
   * Called with the updated usage after every counted attempt (retries included): after its slot
   * is taken and before its rate-limit wait (budget before limiter; see createHttpClient, "attempt
   * lifecycle"). `usage.utcDay` is the day the attempt counts on. Awaited, but never past the
   * request's AbortSignal: on abort the request ends at once as HttpAbortedError and the callback
   * carries on. If it then rejects, the failure is logged at error
   * (LATE_BUDGET_PERSISTENCE_FAILURE_LOG_MESSAGE) and never left unhandled. A callback that throws
   * or rejects before any abort fails that request with its error, so a lost write is never
   * silent. In every case the attempt stays counted: slots are never refunded (an aborted run
   * over-counts by at most the one attempt it had taken a slot for).
   */
  readonly onConsumed?: ((usage: DailyBudgetUsage) => void | Promise<void>) | undefined;
}

/** One host's live daily budget. */
export interface DailyBudgetTracker {
  /**
   * Counts one attempt, then awaits `onConsumed` (abortable; see DailyBudgetPersistence). Rejects
   * with the signal's reason when the signal had already aborted, and throws
   * HttpDailyBudgetExhaustedError when the day's budget is used up; nothing is counted in either
   * case. Never refunds: an attempt that is then aborted, released by a host pause, or fails still
   * counts. Step 2 of the HTTP client's attempt lifecycle (see createHttpClient), before the
   * rate-limit wait.
   */
  readonly consume: (signal?: AbortSignal) => Promise<DailyBudgetUsage>;
  /** Current usage; a counter from an earlier UTC day reads as 0 used. */
  readonly usage: () => DailyBudgetUsage;
}

/** The `msg` logged at error when an `onConsumed` callback rejects after its request was aborted. */
export const LATE_BUDGET_PERSISTENCE_FAILURE_LOG_MESSAGE =
  'Daily-budget onConsumed failed after its request was aborted' as const;

/**
 * Settles like `pending` unless `signal` aborts first: then it rejects with the signal's reason at
 * once, and a later rejection of `pending` goes to `onLateRejection`, so it is never unhandled. The
 * abort listener is removed as soon as `pending` settles.
 */
function settleUnlessAborted(
  pending: Promise<void>,
  signal: AbortSignal,
  onLateRejection: (error: unknown) => void,
): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    let abandoned = false;
    const onAbort = (): void => {
      abandoned = true;
      reject(signal.reason);
    };
    if (signal.aborted) {
      onAbort();
    } else {
      signal.addEventListener('abort', onAbort, { once: true });
    }
    pending.then(
      () => {
        signal.removeEventListener('abort', onAbort);
        resolve();
      },
      (error: unknown) => {
        signal.removeEventListener('abort', onAbort);
        if (abandoned) {
          onLateRejection(error);
        } else {
          reject(error);
        }
      },
    );
  });
}

/** Creates the tracker the client consults before every attempt to a budgeted host, ahead of the rate limiter. */
export function createDailyBudgetTracker(input: {
  readonly host: string;
  readonly limit: number;
  readonly clock: Clock;
  /** M1-12. Where a late `onConsumed` failure is reported; the client passes its own logger. */
  readonly logger: Logger;
  readonly persistence?: DailyBudgetPersistence | undefined;
}): DailyBudgetTracker {
  const { host, limit, clock, logger, persistence } = input;
  const consumedToday = persistence?.consumedToday ?? 0;
  if (!Number.isInteger(consumedToday) || consumedToday < 0) {
    throw new RangeError(
      `Daily budget seed for ${host} must be an integer >= 0, got ${consumedToday}`,
    );
  }
  let state: DailyBudgetState = Object.freeze({
    dayKey: utcDayKey(clock.now()),
    used: consumedToday,
  });

  const consume = async (signal?: AbortSignal): Promise<DailyBudgetUsage> => {
    if (signal?.aborted === true) {
      throw signal.reason; // nothing counted
    }
    const now = clock.now();
    const taken = takeFromDailyBudget(state, limit, now);
    if (!taken.ok) {
      throw new HttpDailyBudgetExhaustedError({
        host,
        limit,
        used: taken.error.used,
        resetsAt: new Date(taken.error.resetsAt).toISOString(),
      });
    }
    state = taken.value;
    const usage = describeDailyBudgetUsage(host, state, limit, now);
    const onConsumed = persistence?.onConsumed;
    if (onConsumed === undefined) {
      return usage;
    }
    // Counted before the callback runs: a rejecting callback or a later abort never un-counts it.
    // A synchronous throw from the callback propagates from here directly.
    const pending = Promise.resolve(onConsumed(usage));
    if (signal === undefined) {
      await pending;
      return usage;
    }
    // The request has already ended when a late failure arrives, so the log line is its only
    // outlet; nothing carries on as if the write had succeeded.
    await settleUnlessAborted(pending, signal, (error) =>
      logger.error({ err: error, host, usage }, LATE_BUDGET_PERSISTENCE_FAILURE_LOG_MESSAGE),
    );
    return usage;
  };

  const usage = (): DailyBudgetUsage => describeDailyBudgetUsage(host, state, limit, clock.now());

  return Object.freeze({ consume, usage });
}
