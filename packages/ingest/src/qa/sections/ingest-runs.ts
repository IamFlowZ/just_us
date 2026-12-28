/**
 * INGEST RUNS: per (source, scope), the latest run, the watermark, the last full pass and the
 * source-modified instant with the store's semantics (latest succeeded row that has one), counts read
 * back leniently, Σ votesMoved, stale `running` rows, and the latest source update seen in the data.
 */
import {
  type DatabaseExecutor,
  RUN_STATUSES,
  type RunStatus,
  SOURCE_SYSTEMS,
  type SourceSystem,
} from '@just-us/db';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { parseIngestScope } from '../parse-ingest-scope.js';
import type { QaRunCounts, QaScopeRuns, QaVoteGroup } from '../qa-report.js';
import { QA_THRESHOLDS } from '../qa-thresholds.js';
import { unresolvedExpiredHolds } from '../unresolved-expired-holds.js';
import { isoInstant, nullableInstantSchema, selectRows } from './sql-rows.js';

/** One `ingest_runs` row as QA reads it. */
export interface QaRunRow {
  readonly source: SourceSystem;
  readonly scope: string;
  readonly status: RunStatus;
  readonly startedAt: string;
  readonly finishedAt: string | null;
  readonly since: string | null;
  readonly watermark: string | null;
  readonly sourceModifiedAt: string | null;
  readonly error: string | null;
  readonly counts: unknown;
}

const counter = z.number().int().nonnegative().catch(0);
/** An ISO instant, else null (missing, malformed, or a row written before M1-12). */
const nullableInstant = z
  .string()
  .refine((value) => !Number.isNaN(Date.parse(value)))
  .nullable()
  .catch(null);
/** §12 lists, read leniently: anything malformed reads as absent (null). */
const expiredHoldsSchema = z
  .array(
    z.object({ key: z.string(), at: z.string().refine((at) => !Number.isNaN(Date.parse(at))) }),
  )
  .nullable()
  .catch(null);
const retriedKeysSchema = z.array(z.string()).nullable().catch(null);
/** `counts` read back leniently: a missing or malformed key is 0 (or no kinds). */
const runCountsSchema = z
  .object({
    fetched: counter.default(0),
    inserted: counter.default(0),
    updated: counter.default(0),
    unchanged: counter.default(0),
    restored: counter.default(0),
    removed: counter.default(0),
    skipped: counter.default(0),
    failed: counter.default(0),
    failedByKind: z.record(z.string(), counter).catch({}).default({}),
    holdsExpired: counter.default(0),
    holdsExpiredOldestAt: nullableInstant,
    expiredHolds: expiredHoldsSchema,
    retriedKeys: retriedKeysSchema,
    votesMoved: counter.default(0),
  })
  .loose()
  .catch({
    fetched: 0,
    inserted: 0,
    updated: 0,
    unchanged: 0,
    restored: 0,
    removed: 0,
    skipped: 0,
    failed: 0,
    failedByKind: {},
    holdsExpired: 0,
    holdsExpiredOldestAt: null,
    expiredHolds: null,
    retriedKeys: null,
    votesMoved: 0,
  });

/** What the expired-hold record reads from a run's counts besides QaRunCounts (design §12). */
interface HoldRecordCounts {
  readonly votesMoved: number;
  readonly expiredHolds: readonly { readonly key: string; readonly at: string }[] | null;
  readonly retriedKeys: readonly string[] | null;
}

/** Pure: one stored counts object → QaRunCounts plus what the expired-hold record reads, parsed once. */
function readRunRecordCounts(counts: unknown): QaRunCounts & HoldRecordCounts {
  const parsed = runCountsSchema.parse(counts ?? {});
  return {
    fetched: parsed.fetched,
    inserted: parsed.inserted,
    updated: parsed.updated,
    unchanged: parsed.unchanged,
    restored: parsed.restored,
    removed: parsed.removed,
    skipped: parsed.skipped,
    failed: parsed.failed,
    failedByKind: parsed.failedByKind,
    holdsExpired: parsed.holdsExpired,
    holdsExpiredOldestAt: parsed.holdsExpiredOldestAt ?? null,
    votesMoved: parsed.votesMoved,
    // Known cost: a House-votes run lists every vote it walked (fetched or confirmed unchanged
    // against the listed date), up to the session's roll calls; the federal-bills list holds only
    // what went out. Bounded per run row, read once per QA report.
    expiredHolds: parsed.expiredHolds ?? null,
    retriedKeys: parsed.retriedKeys ?? null,
  };
}

/** Pure: a stored counts object → QaRunCounts plus votesMoved. */
export function readRunCounts(counts: unknown): QaRunCounts & { readonly votesMoved: number } {
  const { expiredHolds: _holds, retriedKeys: _keys, ...counted } = readRunRecordCounts(counts);
  return counted;
}

/** The latest source updates the data holds, for the "latest update seen" column. */
export interface SourceUpdateIndex {
  /** max(legislators.source_updated_at) by source. */
  readonly legislators: ReadonlyMap<SourceSystem, string>;
  /** max(bills.source_updated_at) by JSON [source, session identifier]. */
  readonly bills: ReadonlyMap<string, string>;
  /** The live vote groups (their latestSourceUpdate). */
  readonly votes: readonly QaVoteGroup[];
}

function compareCodeUnits(left: string, right: string): number {
  if (left < right) {
    return -1;
  }
  return left > right ? 1 : 0;
}

function latestOf<T>(rows: readonly T[], pick: (row: T) => string | null): string | null {
  return rows.reduce<string | null>((latest, row) => {
    const value = pick(row);
    return value !== null && (latest === null || value > latest) ? value : latest;
  }, null);
}

function latestSourceUpdateSeen(
  scope: string,
  sourceModifiedAt: string | null,
  index: SourceUpdateIndex,
): string | null {
  const ref = parseIngestScope(scope);
  switch (ref.kind) {
    case 'federal-members':
      return index.legislators.get('congress_gov') ?? null;
    case 'indiana-people':
      return index.legislators.get('openstates') ?? null;
    case 'federal-bills':
      return index.bills.get(JSON.stringify(['congress_gov', String(ref.congress)])) ?? null;
    case 'indiana-bills':
      return index.bills.get(JSON.stringify(['openstates', ref.session])) ?? null;
    case 'house-votes':
    case 'senate-votes': {
      const source: SourceSystem = ref.kind === 'house-votes' ? 'congress_gov' : 'senate_gov';
      return latestOf(
        index.votes.filter(
          (group) =>
            group.source === source &&
            group.session === String(ref.congress) &&
            group.congressSession === ref.session,
        ),
        (group) => group.latestSourceUpdate,
      );
    }
    case 'indiana-sessions':
      return sourceModifiedAt;
    case 'federal-identifiers':
    // M2-17: a pinned openstates/people commit, not an instant (counts.sourceCommit names it).
    case 'indiana-term-history':
    case 'unknown':
      return null;
  }
}

/** Pure: every run row → one summary per (source, scope), sorted by source then scope. */
export function summarizeScopeRuns(
  rows: readonly QaRunRow[],
  now: Date,
  index: SourceUpdateIndex,
  staleRunningRunAgeMs: number = QA_THRESHOLDS.staleRunningRunAgeMs,
): readonly QaScopeRuns[] {
  const groups = new Map<string, QaRunRow[]>();
  for (const row of rows) {
    const key = JSON.stringify([row.source, row.scope]);
    groups.set(key, [...(groups.get(key) ?? []), row]);
  }
  const staleBefore = now.getTime() - staleRunningRunAgeMs;
  return [...groups.values()]
    .map((runs): QaScopeRuns => {
      const newestFirst = runs.toSorted((left, right) =>
        compareCodeUnits(right.startedAt, left.startedAt),
      );
      const [latest] = newestFirst;
      if (latest === undefined) {
        throw new Error('summarizeScopeRuns: an empty group');
      }
      const succeeded = newestFirst.filter((run) => run.status === 'succeeded');
      const sourceModifiedAt =
        succeeded.find((run) => run.sourceModifiedAt !== null)?.sourceModifiedAt ?? null;
      const { votesMoved: _latestMoves, ...latestCounts } = readRunCounts(latest.counts);
      return {
        source: latest.source,
        scope: latest.scope,
        latest: {
          status: latest.status,
          startedAt: latest.startedAt,
          finishedAt: latest.finishedAt,
          since: latest.since,
          error: latest.error,
          counts: latestCounts,
        },
        lastSucceededAt: succeeded[0]?.startedAt ?? null,
        watermark: succeeded.find((run) => run.watermark !== null)?.watermark ?? null,
        lastFullPassAt: succeeded.find((run) => run.since === null)?.startedAt ?? null,
        sourceModifiedAt,
        latestSourceUpdateSeen: latestSourceUpdateSeen(latest.scope, sourceModifiedAt, index),
        votesMovedTotal: runs.reduce(
          (total, run) => total + readRunCounts(run.counts).votesMoved,
          0,
        ),
        staleRunning: runs.filter(
          (run) => run.status === 'running' && Date.parse(run.startedAt) < staleBefore,
        ).length,
        unresolvedExpiredHolds: unresolvedExpiredHolds(
          runs.map((run) => {
            const counts = readRunRecordCounts(run.counts);
            return {
              status: run.status,
              startedAt: run.startedAt,
              since: run.since,
              holdsExpired: counts.holdsExpired,
              holdsExpiredOldestAt: counts.holdsExpiredOldestAt,
              expiredHolds: counts.expiredHolds,
              retriedKeys: counts.retriedKeys,
            };
          }),
        ),
      };
    })
    .toSorted(
      (left, right) =>
        compareCodeUnits(left.source, right.source) || compareCodeUnits(left.scope, right.scope),
    );
}

const runRowSchema = z.object({
  source: z.enum(SOURCE_SYSTEMS),
  scope: z.string(),
  status: z.enum(RUN_STATUSES),
  started_at: z.string(),
  finished_at: nullableInstantSchema,
  since: nullableInstantSchema,
  watermark: nullableInstantSchema,
  source_modified_at: nullableInstantSchema,
  error: z.string().nullable(),
  counts: z.unknown(),
});

const latestRowSchema = z.object({ key: z.string(), latest: z.string() });

/**
 * Every run row of a legislative source, and the per-source and per-session maxima of source_updated_at. Page-view
 * folds (`access_log`, M2-25) are left out: their scope is a day, so one failed day would stay "latest
 * run failed" for good and the report would grow by a row a day.
 */
export async function readScopeRuns(
  executor: DatabaseExecutor,
  now: Date,
  votes: readonly QaVoteGroup[],
): Promise<readonly QaScopeRuns[]> {
  const rows = await selectRows(
    executor,
    sql`select source::text as source, scope, status::text as status,
               ${isoInstant(sql`started_at`)} as started_at,
               ${isoInstant(sql`finished_at`)} as finished_at,
               ${isoInstant(sql`since`)} as since,
               ${isoInstant(sql`watermark`)} as watermark,
               ${isoInstant(sql`source_modified_at`)} as source_modified_at,
               error, counts
          from ingest_runs
         where source::text <> 'access_log'`,
    runRowSchema,
  );
  const legislatorMaxima = await selectRows(
    executor,
    sql`select source::text as key, ${isoInstant(sql`max(source_updated_at)`)} as latest
          from legislators
         where source_updated_at is not null
         group by source`,
    latestRowSchema,
  );
  const billMaxima = await selectRows(
    executor,
    sql`select json_build_array(b.source::text, s.identifier)::text as key,
               ${isoInstant(sql`max(b.source_updated_at)`)} as latest
          from bills b
          join legislative_sessions s on s.id = b.session_id
         where b.source_updated_at is not null
         group by b.source, s.identifier`,
    latestRowSchema,
  );
  const sourceOf = (key: string): SourceSystem | undefined =>
    SOURCE_SYSTEMS.find((source) => source === key);
  const index: SourceUpdateIndex = {
    legislators: new Map(
      legislatorMaxima.flatMap((row) => {
        const source = sourceOf(row.key);
        return source === undefined ? [] : [[source, row.latest] as const];
      }),
    ),
    // json_build_array(...)::text prints '["openstates", "2026"]'; normalise to JSON.stringify's form.
    bills: new Map(
      billMaxima.map((row) => [JSON.stringify(JSON.parse(row.key) as unknown), row.latest]),
    ),
    votes,
  };
  return summarizeScopeRuns(
    rows.map((row) => ({
      source: row.source,
      scope: row.scope,
      status: row.status,
      startedAt: row.started_at,
      finishedAt: row.finished_at,
      since: row.since,
      watermark: row.watermark,
      sourceModifiedAt: row.source_modified_at,
      error: row.error,
      counts: row.counts,
    })),
    now,
    index,
  );
}
