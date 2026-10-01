/**
 * The `ingest_runs` recorder shared by every ingest command: one row per step and scope, opened as
 * `running`, finished with counts (restored/removed included) and a watermark. The dry-run variant
 * reads watermarks and writes nothing.
 */
import {
  type DatabaseExecutor,
  type IngestRunCounts,
  ingestRuns,
  type SourceSystem,
} from '@just-us/db';
import type { Clock } from '@just-us/shared';
import { and, desc, eq, isNotNull, isNull, sql } from 'drizzle-orm';

/** `ingest_runs.error` of a run a killed process left `running`. */
export const ABANDONED_RUN_ERROR = 'abandoned';
/** The id a dry run hands out instead of a row id. */
export const DRY_RUN_ID_PREFIX = 'dry-run:';

/** How a run ended. */
export interface IngestRunFinish {
  readonly status: 'succeeded' | 'failed';
  readonly counts: IngestRunCounts;
  /** Null for a failed run: a failure never advances the default `--since`. */
  readonly watermark: Date | null;
  readonly error: string | null;
}

/** Reads and writes `ingest_runs`. */
export interface IngestRunStore {
  /** The watermark of the latest `succeeded` run for (source, scope) that has one. */
  readonly lastSuccessfulWatermark: (source: SourceSystem, scope: string) => Promise<Date | null>;
  /** `started_at` of the latest `succeeded` run for (source, scope) whose `since` is null (a full pass; M1-05). */
  readonly lastSuccessfulFullPass: (source: SourceSystem, scope: string) => Promise<Date | null>;
  /** Opens a `running` row and returns its id. */
  readonly start: (input: {
    readonly source: SourceSystem;
    readonly scope: string;
    readonly since: Date | undefined;
  }) => Promise<string>;
  readonly finish: (runId: string, result: IngestRunFinish) => Promise<void>;
  /**
   * `running` rows under `scopePrefix` left by a killed process become `failed` / 'abandoned'. Call
   * only while holding the command's advisory lock, so nobody else is running.
   */
  readonly abandonStaleRuns: (source: SourceSystem, scopePrefix: string) => Promise<number>;
}

function readersFor(
  db: DatabaseExecutor,
): Pick<IngestRunStore, 'lastSuccessfulWatermark' | 'lastSuccessfulFullPass'> {
  return {
    lastSuccessfulWatermark: async (source, scope) => {
      const [row] = await db
        .select({ watermark: ingestRuns.watermark })
        .from(ingestRuns)
        .where(
          and(
            eq(ingestRuns.source, source),
            eq(ingestRuns.scope, scope),
            eq(ingestRuns.status, 'succeeded'),
            isNotNull(ingestRuns.watermark),
          ),
        )
        .orderBy(desc(ingestRuns.startedAt))
        .limit(1);
      return row?.watermark ?? null;
    },
    lastSuccessfulFullPass: async (source, scope) => {
      const [row] = await db
        .select({ startedAt: ingestRuns.startedAt })
        .from(ingestRuns)
        .where(
          and(
            eq(ingestRuns.source, source),
            eq(ingestRuns.scope, scope),
            eq(ingestRuns.status, 'succeeded'),
            isNull(ingestRuns.since),
          ),
        )
        .orderBy(desc(ingestRuns.startedAt))
        .limit(1);
      return row?.startedAt ?? null;
    },
  };
}

/** The database recorder; timestamps come from `clock`. */
export function createIngestRunStore(db: DatabaseExecutor, clock: Clock): IngestRunStore {
  const store: IngestRunStore = {
    ...readersFor(db),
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
        throw new Error(`ingest_runs insert for ${scope} returned no row`);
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
        throw new Error(`ingest_runs row ${runId} not found when finishing it`);
      }
    },
    abandonStaleRuns: async (source, scopePrefix) => {
      const abandoned = await db
        .update(ingestRuns)
        .set({ status: 'failed', error: ABANDONED_RUN_ERROR, finishedAt: new Date(clock.now()) })
        .where(
          and(
            eq(ingestRuns.source, source),
            eq(ingestRuns.status, 'running'),
            sql`starts_with(${ingestRuns.scope}, ${scopePrefix})`,
          ),
        )
        .returning({ id: ingestRuns.id });
      return abandoned.length;
    },
  };
  return Object.freeze(store);
}

/** A dry run is not a run: it reads watermarks and writes no row, so it never moves the default `--since`. */
export function createDryRunIngestRunStore(db: DatabaseExecutor): IngestRunStore {
  const store: IngestRunStore = {
    ...readersFor(db),
    start: ({ scope }) => Promise.resolve(`${DRY_RUN_ID_PREFIX}${scope}`),
    finish: () => Promise.resolve(),
    abandonStaleRuns: () => Promise.resolve(0),
  };
  return Object.freeze(store);
}
