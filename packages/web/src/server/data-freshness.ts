/**
 * "Data last updated": the finish time of the latest successful ingest run, as a view model.
 */
import { type DatabaseExecutor, ingestRuns, type RunStatus } from '@just-us/db';
import { eq, max } from 'drizzle-orm';

export type DataFreshness =
  | { readonly kind: 'never-loaded' }
  | { readonly kind: 'loaded'; readonly lastSuccessfulRunFinishedAt: Date };

/** The time zone dates are shown in: Indiana's, where the readers are. */
export const DISPLAY_TIME_ZONE = 'America/Indiana/Indianapolis';

const SUCCEEDED_RUN_STATUS: RunStatus = 'succeeded';

/** Pure mapper from the aggregate row. */
export function toDataFreshness(row: { readonly lastFinishedAt: Date | null }): DataFreshness {
  return row.lastFinishedAt === null
    ? { kind: 'never-loaded' }
    : { kind: 'loaded', lastSuccessfulRunFinishedAt: row.lastFinishedAt };
}

/** select max(finished_at) from ingest_runs where status = 'succeeded'. */
export async function readDataFreshness(executor: DatabaseExecutor): Promise<DataFreshness> {
  const rows = await executor
    .select({ lastFinishedAt: max(ingestRuns.finishedAt) })
    .from(ingestRuns)
    .where(eq(ingestRuns.status, SUCCEEDED_RUN_STATUS));
  return toDataFreshness({ lastFinishedAt: rows[0]?.lastFinishedAt ?? null });
}

const LONG_DATE_FORMAT = new Intl.DateTimeFormat('en-US', {
  dateStyle: 'long',
  timeZone: DISPLAY_TIME_ZONE,
});

/** 'November 15, 2026', in Indiana time. */
export function formatDisplayDate(instant: Date): string {
  return LONG_DATE_FORMAT.format(instant);
}

/** The machine-readable `<time datetime>` value: the ISO instant. */
export function toDateTimeAttribute(instant: Date): string {
  return instant.toISOString();
}
