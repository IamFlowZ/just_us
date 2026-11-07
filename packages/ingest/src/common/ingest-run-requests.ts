/**
 * Open States request metering through `ingest_runs.counts` (moved from M1-06's run log by M1-08):
 * the HTTP client's daily-budget hook persists each step's request counts on its run row before each
 * request goes out, so even a killed run leaves its count behind, and the next run's budget sums the
 * requests spent on the current UTC day (M1-12: by the day each request counted on, so a step that
 * spans any number of midnights is attributed exactly).
 */
import { type DatabaseExecutor, ingestRuns, type SourceSystem } from '@just-us/db';
import { utcDayKey } from '@just-us/shared';
import { and, eq, gte, sql } from 'drizzle-orm';
import { z } from 'zod';

/** What the request meter persists for the running step. */
export interface StepRequestCounts {
  /** Every request of the step. */
  readonly apiRequests: number;
  /** UTC day ('YYYY-MM-DD') of the step's latest request (its DailyBudgetUsage.utcDay). */
  readonly lastUtcDay: string;
  /** The step's requests on `lastUtcDay`. */
  readonly onLastUtcDay: number;
}

/** Written by the request meter only: the UTC day of the step's latest request. */
export const REQUESTS_LAST_UTC_DAY_KEY = 'apiRequestsLastUtcDay';
/** Written by the request meter only: the step's requests on that day. */
export const REQUESTS_ON_LAST_UTC_DAY_KEY = 'apiRequestsOnLastUtcDay';
/** Legacy (rows from M1-06 to M1-08): read, never written again. */
export const REQUESTS_AFTER_START_DAY_KEY = 'apiRequestsAfterStartDay';
/** Keys the run store's progress and finish writes keep from the row (they replace the rest of `counts`). */
export const METER_ONLY_COUNT_KEYS = [
  REQUESTS_LAST_UTC_DAY_KEY,
  REQUESTS_ON_LAST_UTC_DAY_KEY,
  REQUESTS_AFTER_START_DAY_KEY,
] as const;
/** How far back a run may have started and still be sending requests today: a week (no step runs that long). */
export const API_REQUEST_LOOKBACK_MS = 7 * 86_400_000;
/** A UTC day: the legacy rule reads runs started the day before. */
const UTC_DAY_MS = 86_400_000;

/** Sets the three meter keys on the run's counts (absolute values, so a repeat is a no-op). */
export async function recordIngestRunApiRequests(
  executor: DatabaseExecutor,
  runId: string,
  requests: StepRequestCounts,
): Promise<void> {
  await executor
    .update(ingestRuns)
    .set({
      counts: sql`${ingestRuns.counts} || jsonb_build_object(
        'apiRequests', ${requests.apiRequests}::integer,
        ${REQUESTS_LAST_UTC_DAY_KEY}::text, ${requests.lastUtcDay}::text,
        ${REQUESTS_ON_LAST_UTC_DAY_KEY}::text, ${requests.onLastUtcDay}::integer)`,
    })
    .where(eq(ingestRuns.id, runId));
}

const count = z.number().int().nonnegative();
const apiRequestsCountSchema = z
  .object({
    apiRequests: count.optional(),
    [REQUESTS_LAST_UTC_DAY_KEY]: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .optional(),
    [REQUESTS_ON_LAST_UTC_DAY_KEY]: count.optional(),
    [REQUESTS_AFTER_START_DAY_KEY]: count.optional(),
  })
  .loose();

/**
 * Pure: the requests one run counted on `utcDay`. A row with the M1-12 keys counts its
 * apiRequestsOnLastUtcDay when its last day is `utcDay`. A row without them (written before M1-12)
 * is read by its own rule: apiRequests when it started on `utcDay`, apiRequestsAfterStartDay when it
 * started the day before. A missing or malformed count is 0.
 */
export function apiRequestsOnUtcDay(counts: unknown, startedAt: Date, utcDay: string): number {
  const parsed = apiRequestsCountSchema.safeParse(counts);
  if (!parsed.success) {
    return 0;
  }
  const lastUtcDay = parsed.data[REQUESTS_LAST_UTC_DAY_KEY];
  if (lastUtcDay !== undefined) {
    return lastUtcDay === utcDay ? (parsed.data[REQUESTS_ON_LAST_UTC_DAY_KEY] ?? 0) : 0;
  }
  const startDay = utcDayKey(startedAt.getTime());
  if (startDay === utcDay) {
    return parsed.data.apiRequests ?? 0;
  }
  const dayStart = Date.parse(`${utcDay}T00:00:00.000Z`);
  return startDay === utcDayKey(dayStart - UTC_DAY_MS)
    ? (parsed.data[REQUESTS_AFTER_START_DAY_KEY] ?? 0)
    : 0;
}

/**
 * Requests of `source` counted on `utcDay` ('YYYY-MM-DD'), whatever the runs' status. This is
 * Σ apiRequestsOnLastUtcDay over runs whose apiRequestsLastUtcDay is `utcDay`. A run started any
 * number of days earlier counts its requests on that day, which fixes the two-midnight undercount.
 * Rows written before M1-12 are read by their own rule (see apiRequestsOnUtcDay). Rows started more
 * than API_REQUEST_LOOKBACK_MS earlier are not read. A missing or malformed count is 0.
 */
export async function sumApiRequestsOnUtcDay(
  executor: DatabaseExecutor,
  source: SourceSystem,
  utcDay: string,
): Promise<number> {
  const dayStart = Date.parse(`${utcDay}T00:00:00.000Z`);
  if (Number.isNaN(dayStart)) {
    throw new RangeError(`sumApiRequestsOnUtcDay: utcDay must be YYYY-MM-DD, got ${utcDay}`);
  }
  const rows = await executor
    .select({ counts: ingestRuns.counts, startedAt: ingestRuns.startedAt })
    .from(ingestRuns)
    .where(
      and(
        eq(ingestRuns.source, source),
        gte(ingestRuns.startedAt, new Date(dayStart - API_REQUEST_LOOKBACK_MS)),
      ),
    );
  return rows.reduce(
    (total, row) => total + apiRequestsOnUtcDay(row.counts, row.startedAt, utcDay),
    0,
  );
}
