/**
 * "Data last updated": the finish time of the latest successful ingest run, as a view model.
 */
import { type DatabaseExecutor, ingestRuns, type RunStatus, type SourceSystem } from '@just-us/db';
import { and, eq, max, sql } from 'drizzle-orm';
import { DISPLAY_TIME_ZONE, formatCalendarDate } from './calendar-dates.js';
import { toIsoInstant } from './read-models/view-primitives.js';

export { DISPLAY_TIME_ZONE };

export type DataFreshness =
  | { readonly kind: 'never-loaded' }
  | { readonly kind: 'loaded'; readonly lastSuccessfulRunFinishedAt: Date };

const SUCCEEDED_RUN_STATUS: RunStatus = 'succeeded';
/** Page-view folds (M2-25) load no legislative data, so they never make the data look fresh. */
const PAGE_VIEW_SOURCE: SourceSystem = 'access_log';

/** Pure mapper from the aggregate row. */
export function toDataFreshness(row: { readonly lastFinishedAt: Date | null }): DataFreshness {
  return row.lastFinishedAt === null
    ? { kind: 'never-loaded' }
    : { kind: 'loaded', lastSuccessfulRunFinishedAt: row.lastFinishedAt };
}

/**
 * select max(finished_at) from ingest_runs where status = 'succeeded' and source <> 'access_log'. Compared as text:
 * a database without migration 0006 would refuse the unknown enum value.
 */
export async function readDataFreshness(executor: DatabaseExecutor): Promise<DataFreshness> {
  const rows = await executor
    .select({ lastFinishedAt: max(ingestRuns.finishedAt) })
    .from(ingestRuns)
    .where(
      and(
        eq(ingestRuns.status, SUCCEEDED_RUN_STATUS),
        sql`${ingestRuns.source}::text <> ${PAGE_VIEW_SOURCE}`,
      ),
    );
  return toDataFreshness({ lastFinishedAt: rows[0]?.lastFinishedAt ?? null });
}

/** 'November 15, 2026', in Indiana time (delegates to the shared calendar-dates module). */
export function formatDisplayDate(instant: Date): string {
  return formatCalendarDate(toIsoInstant(instant));
}

/** The machine-readable `<time datetime>` value: the ISO instant. */
export function toDateTimeAttribute(instant: Date): string {
  return instant.toISOString();
}
