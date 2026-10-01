/**
 * Counts Open States requests for the daily budget (design §4.6). The HTTP client calls
 * `onConsumed` for every counted attempt, retries included, before it goes out; the meter
 * attributes it to the running step and persists that step's total to its `ingest_runs` row at
 * once, so a killed run still leaves its request count behind for the next run's budget.
 *
 * Open States resets its daily bucket at 00:00 UTC, and the next run's budget sums the runs started
 * that day. So the meter notices the UTC day change: its count for today restarts at zero, and a
 * step's requests after the UTC day it started on are persisted apart
 * (`apiRequestsAfterStartDay`), for the next day's budget to count although the run row started the
 * day before.
 */
import { type Clock, utcDayKey } from '@just-us/shared';

/** What the meter persists for the running step. */
export interface StepRequestCounts {
  /** Every request of the step. */
  readonly apiRequests: number;
  /** Those sent after the UTC day the step started on had ended (a step that crossed midnight). */
  readonly apiRequestsAfterStartDay: number;
}

/** What the meter needs to persist a step's request counts. */
export type PersistStepRequests = (runId: string, requests: StepRequestCounts) => Promise<void>;

/** The per-process request meter. */
export interface RequestMeter {
  /** The daily-budget hook: counts one request and persists the running step's counts. */
  readonly onConsumed: () => Promise<void>;
  /**
   * Attributes the following requests to a step that started at `startedAt` (its run row's
   * `started_at`); `runId` null in a dry run (nothing persisted).
   */
  readonly beginStep: (runId: string | null, startedAt: Date) => void;
  /** Requests of the running step so far. */
  readonly stepRequests: () => number;
  /** Requests of the whole process so far. */
  readonly totalRequests: () => number;
  /** Requests of the whole process on the current UTC day: zero again once the day changes. */
  readonly requestsToday: () => number;
}

/** Creates a meter. Its counters are the only mutable state, held in this closure. */
export function createRequestMeter(
  persist: PersistStepRequests,
  clock: Pick<Clock, 'now'>,
): RequestMeter {
  let runId: string | null = null;
  let stepStartDay = utcDayKey(clock.now());
  let stepCount = 0;
  let stepCountAfterStartDay = 0;
  let totalCount = 0;
  let countedDay = utcDayKey(clock.now());
  let countOnCountedDay = 0;
  return Object.freeze({
    onConsumed: async (): Promise<void> => {
      const today = utcDayKey(clock.now());
      if (today !== countedDay) {
        // The UTC day changed under a long run: today's count starts again.
        countedDay = today;
        countOnCountedDay = 0;
      }
      countOnCountedDay += 1;
      stepCount += 1;
      totalCount += 1;
      if (today !== stepStartDay) {
        stepCountAfterStartDay += 1;
      }
      if (runId !== null) {
        await persist(runId, {
          apiRequests: stepCount,
          apiRequestsAfterStartDay: stepCountAfterStartDay,
        });
      }
    },
    beginStep: (nextRunId: string | null, startedAt: Date): void => {
      runId = nextRunId;
      stepStartDay = utcDayKey(startedAt.getTime());
      stepCount = 0;
      stepCountAfterStartDay = 0;
    },
    stepRequests: (): number => stepCount,
    totalRequests: (): number => totalCount,
    requestsToday: (): number => (utcDayKey(clock.now()) === countedDay ? countOnCountedDay : 0),
  });
}
