// TODO(M1-08): consolidate with common/ (M1-04's IngestRunStore; `lastSuccessfulFullPass` is
// M1-05 request C2.3).
import { type Database, type IngestRunCounts, ingestRuns, type SourceSystem } from '@just-us/db';
import type { Clock } from '@just-us/shared';
import { and, desc, eq, isNull } from 'drizzle-orm';

/** How a run ended. */
export const FINISHED_RUN_STATUSES = ['succeeded', 'failed'] as const;
/** One of {@link FINISHED_RUN_STATUSES}. */
export type FinishedRunStatus = (typeof FINISHED_RUN_STATUSES)[number];

/** `error` of rows a killed process left `running`. */
export const ABANDONED_RUN_ERROR = 'abandoned' as const;

/** The id the dry-run store hands out; nothing is written under it. */
export const DRY_RUN_ID = 'dry-run' as const;

/** One `ingest_runs` row per run: its start, its end, and the lookups the next run needs. */
export interface IngestRunStore {
  /** Watermark of the latest `succeeded` run for (source, scope), or null. */
  readonly lastSuccessfulWatermark: (source: SourceSystem, scope: string) => Promise<Date | null>;
  /** started_at of the latest `succeeded` run with `since` null (a full pass), or null. */
  readonly lastSuccessfulFullPass: (source: SourceSystem, scope: string) => Promise<Date | null>;
  /** Inserts a `running` row stamped with the injected clock; returns its id. */
  readonly start: (input: {
    readonly source: SourceSystem;
    readonly scope: string;
    readonly since: Date | undefined;
  }) => Promise<string>;
  readonly finish: (
    runId: string,
    result: {
      readonly status: FinishedRunStatus;
      readonly counts: IngestRunCounts;
      readonly watermark: Date | null;
      readonly error: string | null;
    },
  ) => Promise<void>;
  /**
   * Marks `running` rows of (source, scope) failed with error 'abandoned'. Safe only while the
   * caller holds the ingest advisory lock (M1-04 takes it for `ingest federal`), so nobody else can
   * be running; returns how many rows it closed.
   */
  readonly abandonStaleRuns: (source: SourceSystem, scope: string) => Promise<number>;
}

async function readLastSuccessful(
  db: Database,
  source: SourceSystem,
  scope: string,
  fullPassOnly: boolean,
): Promise<{ readonly startedAt: Date; readonly watermark: Date | null } | null> {
  const [row] = await db
    .select({ startedAt: ingestRuns.startedAt, watermark: ingestRuns.watermark })
    .from(ingestRuns)
    .where(
      and(
        eq(ingestRuns.source, source),
        eq(ingestRuns.scope, scope),
        eq(ingestRuns.status, 'succeeded'),
        fullPassOnly ? isNull(ingestRuns.since) : undefined,
      ),
    )
    .orderBy(desc(ingestRuns.startedAt))
    .limit(1);
  return row ?? null;
}

function createRunLookups(
  db: Database,
): Pick<IngestRunStore, 'lastSuccessfulWatermark' | 'lastSuccessfulFullPass'> {
  return {
    lastSuccessfulWatermark: async (source, scope) =>
      (await readLastSuccessful(db, source, scope, false))?.watermark ?? null,
    lastSuccessfulFullPass: async (source, scope) =>
      (await readLastSuccessful(db, source, scope, true))?.startedAt ?? null,
  };
}

/** The database store. Timestamps come from `clock`, so tests control them. */
export function createIngestRunStore(db: Database, clock: Clock): IngestRunStore {
  const store: IngestRunStore = {
    ...createRunLookups(db),
    start: async ({ source, scope, since }) => {
      const [row] = await db
        .insert(ingestRuns)
        .values({
          source,
          scope,
          since: since ?? null,
          startedAt: new Date(clock.now()),
          status: 'running',
        })
        .returning({ id: ingestRuns.id });
      if (row === undefined) {
        throw new Error(`ingest_runs insert returned no row for ${source} ${scope}`);
      }
      return row.id;
    },
    finish: async (runId, result) => {
      const updated = await db
        .update(ingestRuns)
        .set({
          status: result.status,
          counts: result.counts,
          watermark: result.watermark,
          error: result.error,
          finishedAt: new Date(clock.now()),
        })
        .where(eq(ingestRuns.id, runId))
        .returning({ id: ingestRuns.id });
      if (updated.length !== 1) {
        throw new Error(`ingest_runs row ${runId} vanished before it was finished`);
      }
    },
    abandonStaleRuns: async (source, scope) => {
      const closed = await db
        .update(ingestRuns)
        .set({ status: 'failed', error: ABANDONED_RUN_ERROR, finishedAt: new Date(clock.now()) })
        .where(
          and(
            eq(ingestRuns.source, source),
            eq(ingestRuns.scope, scope),
            eq(ingestRuns.status, 'running'),
          ),
        )
        .returning({ id: ingestRuns.id });
      return closed.length;
    },
  };
  return Object.freeze(store);
}

/** Reads watermarks like the database store and writes nothing (`--dry-run`). */
export function createDryRunIngestRunStore(db: Database): IngestRunStore {
  const store: IngestRunStore = {
    ...createRunLookups(db),
    start: () => Promise.resolve(DRY_RUN_ID),
    finish: () => Promise.resolve(),
    abandonStaleRuns: () => Promise.resolve(0),
  };
  return Object.freeze(store);
}
