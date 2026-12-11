/**
 * M1-13 U3 (AC3): `ingest federal --refresh` gives every Senate session a full pass on demand,
 * closed sessions included, through the production seam (`runFederalIngest` with `senateVotesStep`,
 * options as `parseFederalOptions` builds them) over replayed senate.gov fixtures. A forced pass is
 * an ordinary full pass: menu unconditional, every listed vote re-fetched and hash-compared, the row
 * written with `since` null and no `retriedKeys`, so it also clears an expired hold (M1-12 §12).
 */
import { ingestRuns, votes } from '@just-us/db';
import { type Clock, createHttpClient, type FetchFunction, instantClock } from '@just-us/shared';
import { and, asc, eq, isNull } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { createIngestRunStore } from '../../common/ingest-run-store.js';
import { type ExpiredHoldRun, unresolvedExpiredHolds } from '../../qa/unresolved-expired-holds.js';
import { createFederalDependencies } from '../create-federal-dependencies.js';
import type { FederalIngestOptions } from '../federal-options.js';
import { EXIT_CODES, runFederalIngest } from '../run-federal-ingest.js';
import {
  DELEGATION_BIOGUIDE_IDS,
  loadRecordedMembers,
  seedReferenceData,
} from '../testing/federal-database.js';
import { createReplayFetch, FIXED_NOW, TEST_API_KEY } from '../testing/federal-fixtures.js';
import { captureLogger, federalOptions } from '../testing/federal-harness.js';
import { useIsolatedTestDatabase } from '../testing/isolated-test-database.js';
import { rollCallVoteUrl, voteMenuUrl } from './senate-gov-urls.js';
import { senateVotesStep } from './senate-votes-federal-step.js';
import { SENATE_VOTES_SOURCE } from './senate-votes-session.js';
import { menuServedAt, menuWithout } from './testing/step-harness.js';
import { conditionalFetch, replayFixtures, routeFetch, serveStatus } from './testing/test-http.js';

const database = useIsolatedTestDatabase();
const SENATE_HOSTS: ReadonlySet<string> = new Set(['www.senate.gov', 'unitedstates.github.io']);
const MENU_119_2 = voteMenuUrl(119, 2).href;
const MENU_119_1 = voteMenuUrl(119, 1).href;
const VOTE_119_1_00015 = rollCallVoteUrl(119, 1, 15).href;
const SCOPE_119_2 = 'senate:votes:119-2';
const SCOPE_119_1 = 'senate:votes:119-1';
const HOUR_MS = 3_600_000;
const START = FIXED_NOW;
/** The recorded 119-2 menu's own Last-Modified. */
const RECORDED_119_2_LAST_MODIFIED = new Date('2026-09-24T19:16:59.000Z');

/** A clock that moves one second per reading from `startMs`, so every row has its own started_at. */
function tickingClock(startMs: number): Clock {
  let current = startMs;
  return {
    now: () => {
      current += 1_000;
      return current;
    },
    sleep: () => Promise.resolve(),
  };
}

type Routes = ReadonlyMap<string, () => Promise<Response>>;

interface RecordedRequest {
  readonly url: string;
  readonly ifModifiedSince: string | null;
}

interface VotesRun {
  readonly steps: Awaited<ReturnType<typeof runFederalIngest>>['steps'];
  readonly exitCode: number;
  readonly senateRequests: readonly RecordedRequest[];
}

/** One `ingest federal --only votes` over the fixtures, some senate.gov URLs optionally replaced. */
async function runVotes(input: {
  readonly at: number;
  readonly routes?: Routes;
  readonly options?: Partial<FederalIngestOptions>;
}): Promise<VotesRun> {
  const federal = createReplayFetch();
  const senate = conditionalFetch(routeFetch(input.routes ?? new Map(), replayFixtures()));
  const senateRequests: RecordedRequest[] = [];
  const fetch: FetchFunction = (url, init) => {
    if (!SENATE_HOSTS.has(url.hostname)) {
      return federal.fetch(url, init);
    }
    senateRequests.push({
      url: url.href,
      ifModifiedSince: new Headers(init.headers).get('if-modified-since'),
    });
    return senate(url, init);
  };
  const http = createHttpClient({ fetch, clock: instantClock(), random: () => 0 });
  const dependencies = createFederalDependencies({
    db: database.db,
    http,
    apiKey: TEST_API_KEY,
    clock: tickingClock(input.at),
    logger: captureLogger().logger,
    dryRun: false,
  });
  const report = await runFederalIngest(
    { dependencies, database: database.db, pool: database.pool, http, senateVotesStep },
    federalOptions({ only: 'votes', ...input.options }),
  );
  return { steps: report.steps, exitCode: report.exitCode, senateRequests };
}

function menuRequests(run: VotesRun, menu: string): readonly RecordedRequest[] {
  return run.senateRequests.filter((request) => request.url === menu);
}

function sessionStep(run: VotesRun, scope: string) {
  const found = run.steps.find((step) => step.scope === scope);
  if (found === undefined) {
    throw new Error(`no step ${scope}`);
  }
  return found;
}

async function rowsOf(scope: string) {
  return database.db
    .select()
    .from(ingestRuns)
    .where(eq(ingestRuns.scope, scope))
    .orderBy(asc(ingestRuns.startedAt));
}

async function lastFullPass(scope: string): Promise<Date | null> {
  return createIngestRunStore(database.db, instantClock()).lastSuccessfulFullPass(
    SENATE_VOTES_SOURCE,
    scope,
  );
}

async function liveSenateVotes(session: 1 | 2): Promise<readonly number[]> {
  const rows = await database.db
    .select({ roll: votes.rollCallNumber, session: votes.congressSession })
    .from(votes)
    .where(and(eq(votes.source, 'senate_gov'), isNull(votes.removedAt)));
  return rows
    .filter((row) => row.session === session)
    .map((row) => row.roll ?? -1)
    .toSorted((left, right) => left - right);
}

function readNumber(counts: unknown, key: string): number {
  const value: unknown =
    typeof counts === 'object' && counts !== null
      ? Object.getOwnPropertyDescriptor(counts, key)?.value
      : undefined;
  return typeof value === 'number' ? value : 0;
}

function readArray<T>(counts: unknown, key: string): readonly T[] | null {
  const value: unknown =
    typeof counts === 'object' && counts !== null
      ? Object.getOwnPropertyDescriptor(counts, key)?.value
      : undefined;
  return Array.isArray(value) ? (value as readonly T[]) : null;
}

/** QA's view of the scope's rows: what M1-12 §12 still holds on record. */
async function holdsOnRecord(scope: string) {
  const rows = await rowsOf(scope);
  const runs: readonly ExpiredHoldRun[] = rows.map((row) => {
    const holdsExpiredOldestAt: unknown = Object.getOwnPropertyDescriptor(
      row.counts,
      'holdsExpiredOldestAt',
    )?.value;
    return {
      status: row.status,
      startedAt: row.startedAt.toISOString(),
      since: row.since === null ? null : row.since.toISOString(),
      holdsExpired: readNumber(row.counts, 'holdsExpired'),
      holdsExpiredOldestAt: typeof holdsExpiredOldestAt === 'string' ? holdsExpiredOldestAt : null,
      expiredHolds: readArray<{ readonly key: string; readonly at: string }>(
        row.counts,
        'expiredHolds',
      ),
      retriedKeys: readArray<string>(row.counts, 'retriedKeys'),
    };
  });
  return unresolvedExpiredHolds(runs);
}

describe('ingest federal --refresh: a full pass of every Senate session on demand', () => {
  beforeEach(async () => {
    await seedReferenceData(database.db);
    await loadRecordedMembers(database.db, DELEGATION_BIOGUIDE_IDS);
  });

  it('(1) passes both sessions in full, unconditionally, and the next routine run is incremental again', async () => {
    const first = await runVotes({ at: START });
    expect(first.exitCode).toBe(EXIT_CODES.ok);
    const firstFullPass119_1 = await lastFullPass(SCOPE_119_1);
    const firstFullPass119_2 = await lastFullPass(SCOPE_119_2);
    expect(firstFullPass119_1).not.toBeNull();
    const stored119_1 = await liveSenateVotes(1);
    expect(stored119_1.length).toBeGreaterThan(0);

    const refreshed = await runVotes({
      at: START + HOUR_MS,
      options: { refreshSenateSessions: true },
    });
    expect(refreshed.exitCode).toBe(EXIT_CODES.ok);
    // Both menus unconditional, although neither session is due a full pass an hour later.
    expect(menuRequests(refreshed, MENU_119_2)).toEqual([
      { url: MENU_119_2, ifModifiedSince: null },
    ]);
    expect(menuRequests(refreshed, MENU_119_1)).toEqual([
      { url: MENU_119_1, ifModifiedSince: null },
    ]);
    // The closed session re-fetches every stored vote and finds each unchanged.
    const closed = sessionStep(refreshed, SCOPE_119_1);
    expect(closed.since).toBeUndefined();
    expect(closed.counts).toMatchObject({
      fetched: stored119_1.length,
      unchanged: stored119_1.length,
      inserted: 0,
      updated: 0,
      removed: 0,
      failed: 0,
    });
    for (const scope of [SCOPE_119_2, SCOPE_119_1]) {
      const latest = (await rowsOf(scope)).at(-1);
      expect(latest?.status).toBe('succeeded');
      expect(latest?.since).toBeNull();
      expect(latest?.counts).not.toHaveProperty('retriedKeys');
    }
    expect((await lastFullPass(SCOPE_119_1))?.getTime()).toBeGreaterThan(
      firstFullPass119_1?.getTime() ?? Number.POSITIVE_INFINITY,
    );
    expect((await lastFullPass(SCOPE_119_2))?.getTime()).toBeGreaterThan(
      firstFullPass119_2?.getTime() ?? Number.POSITIVE_INFINITY,
    );

    // Without the flag the closed session is incremental and conditional again.
    const routine = await runVotes({ at: START + 2 * HOUR_MS });
    expect(routine.exitCode).toBe(EXIT_CODES.ok);
    expect(menuRequests(routine, MENU_119_1).at(-1)?.ifModifiedSince).not.toBeNull();
    expect((await rowsOf(SCOPE_119_1)).at(-1)?.since).not.toBeNull();
    // A repeat --refresh changes nothing.
    const again = await runVotes({
      at: START + 3 * HOUR_MS,
      options: { refreshSenateSessions: true },
    });
    for (const scope of [SCOPE_119_2, SCOPE_119_1]) {
      expect(sessionStep(again, scope).counts).toMatchObject({
        inserted: 0,
        updated: 0,
        restored: 0,
        removed: 0,
        failed: 0,
      });
    }
  }, 120_000);

  it('(2) a closed-session vote whose hold expired at once is loaded by --refresh, which clears the hold', async () => {
    // A fresh load where 119-1's recorded vote (a 2025 date) fails: its hold is already past the cap.
    const broken = await runVotes({
      at: START,
      routes: new Map([[VOTE_119_1_00015, serveStatus(500)]]),
    });
    expect(sessionStep(broken, SCOPE_119_1).counts).toMatchObject({ failed: 1, holdsExpired: 1 });
    expect(await liveSenateVotes(1)).not.toContain(15);
    expect((await holdsOnRecord(SCOPE_119_1)).count).toBe(1);

    // A routine run gets a 304 menu and never asks for the vote: the hold stays on record.
    const routine = await runVotes({ at: START + HOUR_MS });
    expect(menuRequests(routine, MENU_119_1).at(-1)?.ifModifiedSince).not.toBeNull();
    expect(routine.senateRequests.map((request) => request.url)).not.toContain(VOTE_119_1_00015);
    expect((await holdsOnRecord(SCOPE_119_1)).count).toBe(1);

    // --refresh, the vote served normally: inserted, nothing failed, a full pass on record.
    const refreshed = await runVotes({
      at: START + 2 * HOUR_MS,
      options: { refreshSenateSessions: true },
    });
    expect(refreshed.exitCode).toBe(EXIT_CODES.ok);
    expect(refreshed.senateRequests.map((request) => request.url)).toContain(VOTE_119_1_00015);
    expect(sessionStep(refreshed, SCOPE_119_1).counts).toMatchObject({ inserted: 1, failed: 0 });
    expect(await liveSenateVotes(1)).toContain(15);
    const latest = (await rowsOf(SCOPE_119_1)).at(-1);
    expect(latest?.since).toBeNull();
    expect(latest?.counts).not.toHaveProperty('retriedKeys');
    // M1-12 §12: a later successful full pass resolves the expired hold.
    expect(await holdsOnRecord(SCOPE_119_1)).toEqual({ count: 0, oldestAt: null });
  }, 120_000);

  it('(3) the flag forces full-pass semantics: a vote missing from the menu is marked only with --refresh', async () => {
    await runVotes({ at: START });
    const stored = await liveSenateVotes(2);
    expect(stored).toContain(241);
    // The recorded 119-2 menu minus vote 241, published no earlier than the recorded one.
    const withoutVote = new Map([[MENU_119_2, menuWithout([241], RECORDED_119_2_LAST_MODIFIED)]]);

    // An hour later no weekly pass is due: the incremental run marks nothing.
    const incremental = await runVotes({ at: START + HOUR_MS, routes: withoutVote });
    expect(sessionStep(incremental, SCOPE_119_2).counts).toMatchObject({ removed: 0, failed: 0 });
    expect(await liveSenateVotes(2)).toEqual(stored);

    // The same menu under --refresh: the full pass marks the vanished vote removed (never deleted).
    const refreshed = await runVotes({
      at: START + 2 * HOUR_MS,
      routes: withoutVote,
      options: { refreshSenateSessions: true },
    });
    expect(sessionStep(refreshed, SCOPE_119_2).counts).toMatchObject({ removed: 1, failed: 0 });
    expect(await liveSenateVotes(2)).toEqual(stored.filter((voteNumber) => voteNumber !== 241));
    expect((await rowsOf(SCOPE_119_2)).at(-1)?.since).toBeNull();

    // The full menu again: the vote is restored in place.
    const restored = await runVotes({
      at: START + 3 * HOUR_MS,
      routes: new Map([[MENU_119_2, menuServedAt(RECORDED_119_2_LAST_MODIFIED)]]),
      options: { refreshSenateSessions: true },
    });
    expect(sessionStep(restored, SCOPE_119_2).counts).toMatchObject({ failed: 0 });
    expect(await liveSenateVotes(2)).toEqual(stored);
  }, 120_000);
});
