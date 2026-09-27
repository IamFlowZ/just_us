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
  /** Requests already consumed on the current UTC day (as of client creation). Default 0. */
  readonly consumedToday?: number | undefined;
  /**
   * Called with the updated usage after every counted attempt (retries included), before that
   * attempt's rate-limit wait and before it is sent. Awaited: a callback that never settles holds
   * that request, and neither the caller's AbortSignal nor the per-attempt timeout (which starts
   * later) interrupts it. A callback that throws or rejects fails only that request, with its
   * error, so a lost write cannot go unnoticed; the attempt stays counted and other requests are
   * unaffected.
   */
  readonly onConsumed?: ((usage: DailyBudgetUsage) => void | Promise<void>) | undefined;
}

/** One host's live daily budget. */
export interface DailyBudgetTracker {
  /**
   * Counts one attempt, then awaits `onConsumed`; throws HttpDailyBudgetExhaustedError (before any
   * request) when used up. The HTTP client calls it before the attempt's rate-limit wait, and the
   * count is never refunded: an attempt aborted while queued or in flight, or failed, still counts.
   */
  readonly consume: () => Promise<DailyBudgetUsage>;
  /** Current usage; a counter from an earlier UTC day reads as 0 used. */
  readonly usage: () => DailyBudgetUsage;
}

/**
 * Creates the tracker the client consults before every attempt to a budgeted host, ahead of the
 * rate limiter.
 */
export function createDailyBudgetTracker(input: {
  readonly host: string;
  readonly limit: number;
  readonly clock: Clock;
  readonly persistence?: DailyBudgetPersistence | undefined;
}): DailyBudgetTracker {
  const { host, limit, clock, persistence } = input;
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

  const consume = async (): Promise<DailyBudgetUsage> => {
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
    // Counted before the callback runs: a rejecting callback or a later abort never un-counts it.
    await persistence?.onConsumed?.(usage);
    return usage;
  };

  const usage = (): DailyBudgetUsage => describeDailyBudgetUsage(host, state, limit, clock.now());

  return Object.freeze({ consume, usage });
}
