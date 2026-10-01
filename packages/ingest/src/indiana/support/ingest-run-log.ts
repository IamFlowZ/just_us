/**
 * `ingest_runs` bookkeeping for the Indiana steps (design §3.11): start, progress, finish, the last
 * successful watermark, and today's Open States request count for the daily budget.
 *
 * TODO(M1-08): consolidate with common/ (M1-04 writes its own run store concurrently).
 */
import {
  type DatabaseExecutor,
  type IngestRunCounts,
  ingestRuns,
  type SourceSystem,
} from '@just-us/db';
import { and, desc, eq, gte, isNotNull, type SQL, sql } from 'drizzle-orm';
import { z } from 'zod';

/**
 * The count only the request meter writes (recordIngestRunApiRequests): requests a run made after
 * the UTC day it started on had ended. Progress and finish writes keep it from the row.
 */
const REQUESTS_AFTER_START_DAY_KEY = 'apiRequestsAfterStartDay';
/** A UTC day; the budget is per UTC day. */
const UTC_DAY_MS = 86_400_000;

/** The new `counts` for an update, keeping the meter-only count already on the row. */
function countsKeepingMeterOnlyCount(counts: IngestRunCounts): SQL {
  return sql`${JSON.stringify(counts)}::jsonb || jsonb_strip_nulls(jsonb_build_object(${REQUESTS_AFTER_START_DAY_KEY}::text, ${ingestRuns.counts} -> ${REQUESTS_AFTER_START_DAY_KEY}::text))`;
}

/** What a run row starts with. */
export interface IngestRunStart {
  readonly source: SourceSystem;
  readonly scope: string;
  readonly since: Date | null;
  readonly startedAt: Date;
}

/** How a run ended. */
export interface IngestRunFinish {
  readonly status: 'succeeded' | 'failed';
  readonly finishedAt: Date;
  readonly counts: IngestRunCounts;
  readonly watermark: Date | null;
  /** `${code}: ${message}` (log-safe). */
  readonly error: string | null;
}

/** Inserts a `running` row; returns its id. */
export async function startIngestRun(
  executor: DatabaseExecutor,
  start: IngestRunStart,
): Promise<string> {
  const [row] = await executor
    .insert(ingestRuns)
    .values({
      source: start.source,
      scope: start.scope,
      since: start.since,
      startedAt: start.startedAt,
      status: 'running',
    })
    .returning({ id: ingestRuns.id });
  if (row === undefined) {
    throw new Error(`startIngestRun: no row returned for scope ${start.scope}`);
  }
  return row.id;
}

/**
 * Replaces the run's counts (between pages or bills, never inside a bill's transaction), keeping
 * the request meter's `apiRequestsAfterStartDay`.
 */
export async function recordIngestRunProgress(
  executor: DatabaseExecutor,
  runId: string,
  counts: IngestRunCounts,
): Promise<void> {
  await executor
    .update(ingestRuns)
    .set({ counts: countsKeepingMeterOnlyCount(counts) })
    .where(eq(ingestRuns.id, runId));
}

/**
 * Sets `counts.apiRequests` (and, once the run has crossed midnight UTC,
 * `counts.apiRequestsAfterStartDay`), keeping the other counts: called from the HTTP client's
 * daily-budget hook before each request goes out, so even a killed run leaves its request count
 * behind for the next run's budget.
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

/** Finishes the run row. */
export async function finishIngestRun(
  executor: DatabaseExecutor,
  runId: string,
  finish: IngestRunFinish,
): Promise<void> {
  await executor
    .update(ingestRuns)
    .set({
      status: finish.status,
      finishedAt: finish.finishedAt,
      counts: countsKeepingMeterOnlyCount(finish.counts),
      watermark: finish.watermark,
      error: finish.error,
    })
    .where(eq(ingestRuns.id, runId));
}

/** Watermark of the most recently started succeeded run of `scope` that has one. */
export async function findLastSuccessfulWatermark(
  executor: DatabaseExecutor,
  scope: string,
): Promise<Date | null> {
  const [row] = await executor
    .select({ watermark: ingestRuns.watermark })
    .from(ingestRuns)
    .where(
      and(
        eq(ingestRuns.scope, scope),
        eq(ingestRuns.status, 'succeeded'),
        isNotNull(ingestRuns.watermark),
      ),
    )
    .orderBy(desc(ingestRuns.startedAt))
    .limit(1);
  return row?.watermark ?? null;
}

/** `started_at` of the most recent succeeded run of `scope` (P in design §3.6). */
export async function findLastSuccessfulRunStart(
  executor: DatabaseExecutor,
  scope: string,
): Promise<Date | null> {
  const [row] = await executor
    .select({ startedAt: ingestRuns.startedAt })
    .from(ingestRuns)
    .where(and(eq(ingestRuns.scope, scope), eq(ingestRuns.status, 'succeeded')))
    .orderBy(desc(ingestRuns.startedAt))
    .limit(1);
  return row?.startedAt ?? null;
}

const apiRequestsCountSchema = z
  .object({
    apiRequests: z.number().int().nonnegative().optional(),
    [REQUESTS_AFTER_START_DAY_KEY]: z.number().int().nonnegative().optional(),
  })
  .loose();

/**
 * The requests of `source` spent since `since`, a UTC midnight (the start of the budget day),
 * whatever the runs' status (a failed or killed run spent its requests too): Σ `apiRequests` of
 * runs started at or after it, plus Σ `apiRequestsAfterStartDay` of runs started the day before (a
 * run that crossed midnight spent those after it). A missing or malformed count is 0. A run is not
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
