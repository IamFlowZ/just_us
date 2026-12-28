/** INGEST RUNS: the week's `ingest_runs`, grouped by scope (M2-26 §4.3). The error text is never read. */
import type { DatabaseExecutor } from '@just-us/db';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  countSchema,
  isoInstant,
  nullableInstantSchema,
  selectRows,
} from '../../qa/sections/sql-rows.js';
import type { IngestSection } from '../digest-model.js';
import { toDigestText } from '../digest-text.js';
import type { DigestWindow } from '../digest-window.js';

const MAX_SCOPE_LENGTH = 28;
const PAGE_VIEW_FOLD_SOURCE = 'access_log';

const scopeRowSchema = z.object({
  source: z.string(),
  scope: z.string(),
  succeeded: countSchema,
  failed: countSchema,
  running: countSchema,
  inserted: countSchema,
  updated: countSchema,
  failed_items: countSchema,
  last_succeeded_at: nullableInstantSchema,
});
/** One (source, scope) with a run in the week. */
export type IngestScopeRow = z.output<typeof scopeRowSchema>;

/** Every scope with a run started in the week. */
export async function readIngestScopeRows(
  executor: DatabaseExecutor,
  window: DigestWindow,
): Promise<readonly IngestScopeRow[]> {
  // A missing or malformed count reads as 0, as in the QA report.
  const counter = (key: string) => sql`coalesce(sum(
    case when jsonb_typeof(run.counts -> ${key}::text) = 'number' then (run.counts ->> ${key}::text)::numeric end
  ), 0)::int`;
  return selectRows(
    executor,
    sql`
      select
        run.source::text as source,
        run.scope as scope,
        (count(*) filter (where run.status = 'succeeded'))::int as succeeded,
        (count(*) filter (where run.status = 'failed'))::int as failed,
        (count(*) filter (where run.status = 'running'))::int as running,
        ${counter('inserted')} as inserted,
        ${counter('updated')} as updated,
        ${counter('failed')} as failed_items,
        (
          select ${isoInstant(sql`max(earlier.finished_at)`)}
          from ingest_runs earlier
          where earlier.source = run.source and earlier.scope = run.scope
            and earlier.status = 'succeeded'
        ) as last_succeeded_at
      from ingest_runs run
      where run.started_at >= ${window.startAt}::timestamptz
        and run.started_at < ${window.endAt}::timestamptz
      group by run.source, run.scope
      order by run.scope, run.source`,
    scopeRowSchema,
  );
}

/** Pure. The page-view fold has a scope per day, so its runs are one line instead of seven. */
export function summarizeIngestRuns(rows: readonly IngestScopeRow[]): IngestSection {
  const folds = rows.filter(({ source }) => source === PAGE_VIEW_FOLD_SOURCE);
  return {
    scopes: rows
      .filter(({ source }) => source !== PAGE_VIEW_FOLD_SOURCE)
      .map((row) => ({
        scope: toDigestText(row.scope, MAX_SCOPE_LENGTH),
        succeeded: row.succeeded,
        failed: row.failed,
        running: row.running,
        inserted: row.inserted,
        updated: row.updated,
        failedItems: row.failed_items,
        lastSucceededAt: row.last_succeeded_at,
      })),
    pageViewFolds: {
      succeeded: folds.reduce((sum, { succeeded }) => sum + succeeded, 0),
      failed: folds.reduce((sum, { failed }) => sum + failed, 0),
    },
  };
}
