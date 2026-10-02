/**
 * Test support: `ingest_runs` rows written through the common store (M1-08), with the instants a test
 * chooses, and the store's watermark reader for Indiana scopes.
 */
import type { DatabaseExecutor, IngestRunCounts } from '@just-us/db';
import { createIngestRunStore } from '../../common/ingest-run-store.js';

/** A run that started and finished at chosen instants. */
export interface FinishedRunInput {
  readonly scope: string;
  readonly since: Date | null;
  readonly startedAt: Date;
  readonly finishedAt: Date;
  readonly status: 'succeeded' | 'failed';
  readonly counts: IngestRunCounts;
  readonly watermark: Date | null;
  readonly error: string | null;
}

/** Starts and finishes an `openstates` run row; returns its id. */
export async function recordFinishedOpenStatesRun(
  db: DatabaseExecutor,
  input: FinishedRunInput,
): Promise<string> {
  let now = input.startedAt.getTime();
  const runs = createIngestRunStore(db, { now: () => now });
  const runId = await runs.start({
    source: 'openstates',
    scope: input.scope,
    since: input.since ?? undefined,
  });
  now = input.finishedAt.getTime();
  await runs.finish(runId, {
    status: input.status,
    counts: input.counts,
    watermark: input.watermark,
    error: input.error,
  });
  return runId;
}

/** The default `--since` base of an Indiana scope: the latest succeeded `openstates` watermark. */
export function lastOpenStatesWatermark(db: DatabaseExecutor, scope: string): Promise<Date | null> {
  return createIngestRunStore(db, { now: () => 0 }).lastSuccessfulWatermark('openstates', scope);
}
