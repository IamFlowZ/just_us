/**
 * Open States request metering through `ingest_runs.counts` (moved from M1-06's run log by M1-08):
 * the HTTP client's daily-budget hook persists each step's request count on its run row before each
 * request goes out, so even a killed run leaves its count behind, and the next run's budget sums the
 * requests spent since the UTC midnight.
 */
import { type DatabaseExecutor, ingestRuns, type SourceSystem } from '@just-us/db';
import { and, eq, gte, sql } from 'drizzle-orm';
import { z } from 'zod';

/**
 * The count only the request meter writes: requests a run made after the UTC day it started on had
 * ended. The store's progress and finish writes keep it from the row.
 */
export const REQUESTS_AFTER_START_DAY_KEY = 'apiRequestsAfterStartDay';
/** A UTC day; the budget is per UTC day. */
const UTC_DAY_MS = 86_400_000;

/**
 * Sets `counts.apiRequests` (and `counts.apiRequestsAfterStartDay` once the run has crossed midnight
 * UTC), keeping the other counts: called from the HTTP client's daily-budget hook before each
 * request goes out.
 */
export async function recordIngestRunApiRequests(
  executor: DatabaseExecutor,
  runId: string,
  apiRequests: number,
  apiRequestsAfterStartDay = 0,
): Promise<void> {
  const afterStartDay =
    apiRequestsAfterStartDay > 0
      ? sql`jsonb_build_object(${REQUESTS_AFTER_START_DAY_KEY}::text, ${apiRequestsAfterStartDay}::integer)`
      : sql`'{}'::jsonb`;
  await executor
    .update(ingestRuns)
    .set({
      counts: sql`${ingestRuns.counts} || jsonb_build_object('apiRequests', ${apiRequests}::integer) || ${afterStartDay}`,
    })
    .where(eq(ingestRuns.id, runId));
}

const apiRequestsCountSchema = z
  .object({
    apiRequests: z.number().int().nonnegative().optional(),
    [REQUESTS_AFTER_START_DAY_KEY]: z.number().int().nonnegative().optional(),
  })
  .loose();

/**
 * The requests of `source` spent since `since`, a UTC midnight (the start of the budget day),
 * whatever the runs' status (a failed or killed run spent its requests too): Σ `apiRequests` of runs
 * started at or after it, plus Σ `apiRequestsAfterStartDay` of runs started the day before (a run
 * that crossed midnight spent those after it). A missing or malformed count is 0. A run is not
 * expected to cross two midnights (the day's 250 requests take under an hour at 10 a minute).
 */
export async function sumApiRequestsSince(
  executor: DatabaseExecutor,
  source: SourceSystem,
  since: Date,
): Promise<number> {
  const rows = await executor
    .select({ counts: ingestRuns.counts, startedAt: ingestRuns.startedAt })
    .from(ingestRuns)
    .where(
      and(
        eq(ingestRuns.source, source),
        gte(ingestRuns.startedAt, new Date(since.getTime() - UTC_DAY_MS)),
      ),
    );
  return rows.reduce((total, row) => {
    const parsed = apiRequestsCountSchema.safeParse(row.counts);
    if (!parsed.success) {
      return total;
    }
    const spentSince =
      row.startedAt.getTime() >= since.getTime()
        ? parsed.data.apiRequests
        : parsed.data[REQUESTS_AFTER_START_DAY_KEY];
    return total + (spentSince ?? 0);
  }, 0);
}
