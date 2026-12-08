/**
 * Counts Open States requests for the daily budget (design M1-06 §4.6, M1-12 §4.7). The HTTP client
 * calls `onConsumed` for every counted attempt, retries included, before it goes out; the meter
 * attributes it to the running step and persists that step's counts to its `ingest_runs` row at
 * once, so a killed run still leaves its request count behind for the next run's budget.
 *
 * Open States resets its daily bucket at 00:00 UTC. Each request counts on the UTC day its
 * DailyBudgetUsage names (`usage.utcDay`, the tracker's own reading), so the tracker and the meter
 * never disagree about which side of midnight it fell on. The step persists the day of its latest
 * request and its count on that day; the next run's budget sums those for today
 * (`sumApiRequestsOnUtcDay`), however many midnights the step spanned.
 */
import { type Clock, type DailyBudgetUsage, utcDayKey } from '@just-us/shared';
import type { StepRequestCounts } from '../../common/ingest-run-requests.js';

export type { StepRequestCounts } from '../../common/ingest-run-requests.js';

/** What the meter needs to persist a step's request counts. */
export type PersistStepRequests = (runId: string, requests: StepRequestCounts) => Promise<void>;

/** The per-process request meter. */
export interface RequestMeter {
  /** The daily-budget hook: counts one request on `usage.utcDay` and persists the running step's counts. */
  readonly onConsumed: (usage: DailyBudgetUsage) => Promise<void>;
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
  let stepCount = 0;
  let stepLastUtcDay = utcDayKey(clock.now());
  let stepOnLastUtcDay = 0;
  let totalCount = 0;
  let countedDay = utcDayKey(clock.now());
  let countOnCountedDay = 0;
  return Object.freeze({
    onConsumed: async (usage: DailyBudgetUsage): Promise<void> => {
      const day = usage.utcDay;
      if (day !== countedDay) {
        // The UTC day changed under a long run: the process's count for the day starts again.
        countedDay = day;
        countOnCountedDay = 0;
      }
      if (day !== stepLastUtcDay) {
        stepLastUtcDay = day;
        stepOnLastUtcDay = 0;
      }
      countOnCountedDay += 1;
      stepOnLastUtcDay += 1;
      stepCount += 1;
      totalCount += 1;
      if (runId !== null) {
        await persist(runId, {
          apiRequests: stepCount,
          lastUtcDay: stepLastUtcDay,
          onLastUtcDay: stepOnLastUtcDay,
        });
      }
    },
    beginStep: (nextRunId: string | null, startedAt: Date): void => {
      runId = nextRunId;
      stepCount = 0;
      stepLastUtcDay = utcDayKey(startedAt.getTime());
      stepOnLastUtcDay = 0;
    },
    stepRequests: (): number => stepCount,
    totalRequests: (): number => totalCount,
    requestsToday: (): number => (utcDayKey(clock.now()) === countedDay ? countOnCountedDay : 0),
  });
}
