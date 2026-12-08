/**
 * The `ingest_runs` store shared by every ingest command (federal, Senate, crosswalk, Indiana): one
 * row per step and scope, opened `running`, progress recorded between items, finished with counts, a
 * watermark and the source's own last-modified instant. The dry-run variant reads like the database
 * store and writes nothing.
 */
import {
  type DatabaseExecutor,
  type IngestRunCounts,
  ingestRuns,
  type SourceSystem,
} from '@just-us/db';
import type { Clock } from '@just-us/shared';
import { and, desc, eq, isNotNull, isNull, type SQL, sql } from 'drizzle-orm';
import { DRY_RUN_ID_PREFIX } from './dry-run.js';
import { METER_ONLY_COUNT_KEYS } from './ingest-run-requests.js';

/** `ingest_runs.error` of a run a killed process left `running`. */
export const ABANDONED_RUN_ERROR = 'abandoned';

/** How a run ended. */
export interface IngestRunFinish {
  readonly status: 'succeeded' | 'failed';
  readonly counts: IngestRunCounts;
  /** Null for a failed run: a failure never advances the default `--since`. */
  readonly watermark: Date | null;
  readonly error: string | null;
  /** The window actually used, when it differs from the one the run started with (P5's fallback). Omitted: unchanged. */
  readonly since?: Date | null | undefined;
  /** `ingest_runs.source_modified_at` (S1). Omitted: null. */
  readonly sourceModifiedAt?: Date | null | undefined;
}

/**
 * Which `running` rows `abandonStaleRuns` closes (M1-09 R2): exactly one scope, or a family whose
 * prefix ends at a ':' boundary. The template literal makes a prefix without its trailing ':' a
 * compile error; {@link assertStaleRunMatch} catches casts at runtime.
 */
export type StaleRunMatch = { readonly scope: string } | { readonly scopePrefix: `${string}:` };

/**
 * Throws a RangeError for an empty scope, or a prefix that is empty before its ':' or does not end
 * in ':' (a plain prefix would close 'indiana:bills:2018ss1' with 'indiana:bills:2018').
 */
export function assertStaleRunMatch(match: StaleRunMatch): void {
  if ('scope' in match) {
    if (match.scope.length === 0) {
      throw new RangeError('abandonStaleRuns: the scope must not be empty');
    }
    return;
  }
  const prefix: string = match.scopePrefix;
  if (prefix.length < 2 || !prefix.endsWith(':')) {
    throw new RangeError(
      `abandonStaleRuns: a scopePrefix must name a family and end in ':', got "${prefix}"`,
    );
  }
}

/** Reads and writes `ingest_runs`; one implementation for every command. */
export interface IngestRunStore {
  /** Watermark of the latest succeeded run of (source, scope) that has one. */
  readonly lastSuccessfulWatermark: (source: SourceSystem, scope: string) => Promise<Date | null>;
  /** started_at of the latest succeeded run of (source, scope) whose since is null (a full pass). */
  readonly lastSuccessfulFullPass: (source: SourceSystem, scope: string) => Promise<Date | null>;
  /** started_at of the latest succeeded run of (source, scope) (Indiana people's P). */
  readonly lastSuccessfulRunStart: (source: SourceSystem, scope: string) => Promise<Date | null>;
  /** source_modified_at of the latest succeeded run of (source, scope) that has one (P5). */
  readonly lastSuccessfulSourceModifiedAt: (
    source: SourceSystem,
    scope: string,
  ) => Promise<Date | null>;
  /** Opens a `running` row stamped by the store's clock; returns its id. */
  readonly start: (input: {
    readonly source: SourceSystem;
    readonly scope: string;
    readonly since: Date | undefined;
  }) => Promise<string>;
  /** Replaces the counts between items, never inside an item's transaction; keeps the meter-only keys. */
  readonly recordProgress: (runId: string, counts: IngestRunCounts) => Promise<void>;
  /** Keeps the meter-only keys (METER_ONLY_COUNT_KEYS). @throws Error when the row is missing. */
  readonly finish: (runId: string, result: IngestRunFinish) => Promise<void>;
  /**
   * `running` rows of `source` that `match` names become failed / 'abandoned'; returns how many.
   * `{ scope }` closes exactly that scope; `{ scopePrefix }` closes a family and must end in ':'.
   * Call only while holding the advisory lock that covers every scope matched.
   * @throws RangeError for a match {@link assertStaleRunMatch} rejects, before any statement.
   */
  readonly abandonStaleRuns: (source: SourceSystem, match: StaleRunMatch) => Promise<number>;
}

/** The read half, shared by the database and dry-run stores. */
type IngestRunReaders = Pick<
  IngestRunStore,
  | 'lastSuccessfulWatermark'
  | 'lastSuccessfulFullPass'
  | 'lastSuccessfulRunStart'
  | 'lastSuccessfulSourceModifiedAt'
>;

function succeededRunsOf(source: SourceSystem, scope: string, extra?: SQL): SQL | undefined {
  return and(
    eq(ingestRuns.source, source),
    eq(ingestRuns.scope, scope),
    eq(ingestRuns.status, 'succeeded'),
    extra,
  );
}

function readersFor(db: DatabaseExecutor): IngestRunReaders {
  return {
    lastSuccessfulWatermark: async (source, scope) => {
      const [row] = await db
        .select({ watermark: ingestRuns.watermark })
        .from(ingestRuns)
        .where(succeededRunsOf(source, scope, isNotNull(ingestRuns.watermark)))
        .orderBy(desc(ingestRuns.startedAt))
        .limit(1);
      return row?.watermark ?? null;
    },
    lastSuccessfulFullPass: async (source, scope) => {
      const [row] = await db
        .select({ startedAt: ingestRuns.startedAt })
        .from(ingestRuns)
        .where(succeededRunsOf(source, scope, isNull(ingestRuns.since)))
        .orderBy(desc(ingestRuns.startedAt))
        .limit(1);
      return row?.startedAt ?? null;
    },
    lastSuccessfulRunStart: async (source, scope) => {
      const [row] = await db
        .select({ startedAt: ingestRuns.startedAt })
        .from(ingestRuns)
        .where(succeededRunsOf(source, scope))
        .orderBy(desc(ingestRuns.startedAt))
        .limit(1);
      return row?.startedAt ?? null;
    },
    lastSuccessfulSourceModifiedAt: async (source, scope) => {
      const [row] = await db
        .select({ sourceModifiedAt: ingestRuns.sourceModifiedAt })
        .from(ingestRuns)
        .where(succeededRunsOf(source, scope, isNotNull(ingestRuns.sourceModifiedAt)))
        .orderBy(desc(ingestRuns.startedAt))
        .limit(1);
      return row?.sourceModifiedAt ?? null;
    },
  };
}

/**
 * The new `counts` for an update, keeping the counts only the request meter writes
 * (METER_ONLY_COUNT_KEYS, see ingest-run-requests.ts) from the row. A no-op merge where nothing
 * meters: the keys are absent and `jsonb_strip_nulls` drops the nulls they would read.
 */
function countsKeepingMeterOnlyCount(counts: IngestRunCounts): SQL {
  const kept = sql.join(
    METER_ONLY_COUNT_KEYS.map((key) => sql`${key}::text, ${ingestRuns.counts} -> ${key}::text`),
    sql`, `,
  );
  return sql`${JSON.stringify(counts)}::jsonb || jsonb_strip_nulls(jsonb_build_object(${kept}))`;
}

/** The database store; timestamps come from `clock`. */
export function createIngestRunStore(
  db: DatabaseExecutor,
  clock: Pick<Clock, 'now'>,
): IngestRunStore {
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
        throw new Error(`ingest_runs insert for ${source} ${scope} returned no row`);
      }
      return row.id;
    },
    recordProgress: async (runId, counts) => {
      await db
        .update(ingestRuns)
        .set({ counts: countsKeepingMeterOnlyCount(counts) })
        .where(eq(ingestRuns.id, runId));
    },
    finish: async (runId, result) => {
      const updated = await db
        .update(ingestRuns)
        .set({
          status: result.status,
          counts: countsKeepingMeterOnlyCount(result.counts),
          watermark: result.watermark,
          error: result.error,
          finishedAt: new Date(clock.now()),
          sourceModifiedAt: result.sourceModifiedAt ?? null,
          ...(result.since === undefined ? {} : { since: result.since }),
        })
        .where(eq(ingestRuns.id, runId))
        .returning({ id: ingestRuns.id });
      if (updated.length !== 1) {
        throw new Error(`ingest_runs row ${runId} not found when finishing it`);
      }
    },
    abandonStaleRuns: async (source, match) => {
      assertStaleRunMatch(match);
      const scopeCondition =
        'scope' in match
          ? eq(ingestRuns.scope, match.scope)
          : sql`starts_with(${ingestRuns.scope}, ${match.scopePrefix})`;
      const abandoned = await db
        .update(ingestRuns)
        .set({ status: 'failed', error: ABANDONED_RUN_ERROR, finishedAt: new Date(clock.now()) })
        .where(and(eq(ingestRuns.source, source), eq(ingestRuns.status, 'running'), scopeCondition))
        .returning({ id: ingestRuns.id });
      return abandoned.length;
    },
  };
  return Object.freeze(store);
}

/**
 * Reads like the database store and writes nothing; ids are `dry-run:{scope}`. A dry run is not a
 * run: it never moves the default `--since`.
 */
export function createDryRunIngestRunStore(db: DatabaseExecutor): IngestRunStore {
  const store: IngestRunStore = {
    ...readersFor(db),
    start: ({ scope }) => Promise.resolve(`${DRY_RUN_ID_PREFIX}${scope}`),
    recordProgress: () => Promise.resolve(),
    finish: () => Promise.resolve(),
    abandonStaleRuns: async (_source, match) => {
      assertStaleRunMatch(match);
      return 0;
    },
  };
  return Object.freeze(store);
}
