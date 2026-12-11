/**
 * M1-08 AC8 / AC11 (tester): the menu-loss guard's fallback and overrides, driven from the outside
 * through the production seam (`runFederalIngest` with `senateVotesStep`, options as
 * `parseFederalOptions` builds them), over replayed senate.gov fixtures. Where the implementer's
 * step tests call the single-session runner, these prove the flags survive the wiring: a refused
 * full pass yields a non-marking incremental run that `succeeded` with a non-null `since`, one
 * `menu-lost-votes` failed item and exit 3; the stale check compares Last-Modified with the last
 * TRUSTED menu's, never with the `Date` header or the watermark; `--max-vanished` and
 * `--allow-stale-menu` reach the guard.
 */
import { ingestRuns, votes } from '@just-us/db';
import { withDeletesForbidden } from '@just-us/db/testing';
import { type Clock, createHttpClient, type FetchFunction, instantClock } from '@just-us/shared';
import { and, asc, eq, isNull } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { createFederalDependencies } from '../create-federal-dependencies.js';
import type { FederalIngestOptions } from '../federal-options.js';
import { EXIT_CODES, runFederalIngest } from '../run-federal-ingest.js';
import {
  DELEGATION_BIOGUIDE_IDS,
  loadRecordedMembers,
  seedReferenceData,
} from '../testing/federal-database.js';
import {
  createReplayFetch,
  FIXED_NOW,
  frozenClockAt,
  TEST_API_KEY,
} from '../testing/federal-fixtures.js';
import { captureLogger, federalOptions } from '../testing/federal-harness.js';
import { useIsolatedTestDatabase } from '../testing/isolated-test-database.js';
import { rollCallVoteUrl, voteMenuUrl } from './senate-gov-urls.js';
import { senateVotesStep } from './senate-votes-federal-step.js';
import { emptyMenuServedAt, menuServedAt, menuWithout } from './testing/step-harness.js';
import { conditionalFetch, replayFixtures, routeFetch, serveStatus } from './testing/test-http.js';

const database = useIsolatedTestDatabase();
const SENATE_HOSTS: ReadonlySet<string> = new Set(['www.senate.gov', 'unitedstates.github.io']);
const MENU_119_2 = voteMenuUrl(119, 2).href;
const MENU_119_1 = voteMenuUrl(119, 1).href;
const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;

/** The recorded 119-2 menu's own Last-Modified (Thu, 24 Sep 2026 19:16:59 GMT). */
const RECORDED_MENU_LAST_MODIFIED = new Date('2026-09-24T19:16:59.000Z');
const FIVE_VOTES = [9, 50, 73, 225, 228] as const;
const SIX_VOTES = [...FIVE_VOTES, 241] as const;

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

/** The same menu with a `Date` header of the caller's choosing (the server clock, not the document's age). */
function withDateHeader(serve: () => Promise<Response>, date: Date): () => Promise<Response> {
  return async () => {
    const response = await serve();
    const headers = new Headers(response.headers);
    headers.set('date', date.toUTCString());
    return new Response(response.body, { status: response.status, headers });
  };
}

type Routes = ReadonlyMap<string, () => Promise<Response>>;

interface VotesRun {
  readonly steps: Awaited<ReturnType<typeof runFederalIngest>>['steps'];
  readonly exitCode: number;
  readonly senateMenuRequests: readonly {
    readonly url: string;
    readonly ifModifiedSince: string | null;
  }[];
  readonly logs: ReturnType<ReturnType<typeof captureLogger>['lines']>;
}

/** One `ingest federal --only votes` over the fixtures, the Senate menus optionally replaced. */
async function runVotes(input: {
  readonly at: number;
  readonly routes?: Routes;
  readonly options?: Partial<FederalIngestOptions>;
  /** Replaces the ticking clock, e.g. a clock frozen at an exact instant for a boundary. */
  readonly clock?: Clock;
}): Promise<VotesRun> {
  const federal = createReplayFetch();
  const senate = conditionalFetch(routeFetch(input.routes ?? new Map(), replayFixtures()));
  const senateMenuRequests: { url: string; ifModifiedSince: string | null }[] = [];
  const fetch: FetchFunction = (url, init) => {
    if (!SENATE_HOSTS.has(url.hostname)) {
      return federal.fetch(url, init);
    }
    if (url.href === MENU_119_2 || url.href === MENU_119_1) {
      senateMenuRequests.push({
        url: url.href,
        ifModifiedSince: new Headers(init.headers).get('if-modified-since'),
      });
    }
    return senate(url, init);
  };
  const http = createHttpClient({ fetch, clock: instantClock(), random: () => 0 });
  const captured = captureLogger();
  const dependencies = createFederalDependencies({
    db: database.db,
    http,
    apiKey: TEST_API_KEY,
    clock: input.clock ?? tickingClock(input.at),
    logger: captured.logger,
    dryRun: false,
  });
  const report = await runFederalIngest(
    { dependencies, database: database.db, pool: database.pool, http, senateVotesStep },
    federalOptions({ only: 'votes', ...input.options }),
  );
  return {
    steps: report.steps,
    exitCode: report.exitCode,
    senateMenuRequests,
    logs: captured.lines(),
  };
}

async function senateRows(scope: string) {
  return database.db
    .select()
    .from(ingestRuns)
    .where(eq(ingestRuns.scope, scope))
    .orderBy(asc(ingestRuns.startedAt));
}

async function liveSenateVoteNumbers(): Promise<readonly number[]> {
  const rows = await database.db
    .select({ roll: votes.rollCallNumber, session: votes.congressSession })
    .from(votes)
    .where(and(eq(votes.source, 'senate_gov'), isNull(votes.removedAt)));
  return rows
    .filter((row) => row.session === 2)
    .map((row) => row.roll ?? -1)
    .toSorted((left, right) => left - right);
}

function sessionStep(run: VotesRun, scope: string) {
  const found = run.steps.find((step) => step.scope === scope);
  if (found === undefined) {
    throw new Error(`no step ${scope}`);
  }
  return found;
}

const START = FIXED_NOW;

describe('a refused weekly full pass falls back, through the production seam', () => {
  beforeEach(async () => {
    await seedReferenceData(database.db);
    await loadRecordedMembers(database.db, DELEGATION_BIOGUIDE_IDS);
  });

  it('(1) stale menu: non-marking incremental run, succeeded, since set, one menu-lost-votes item, exit 3', async () => {
    const first = await runVotes({ at: START });
    expect(first.exitCode).toBe(EXIT_CODES.ok);
    const [firstRow] = await senateRows('senate:votes:119-2');
    expect(firstRow).toMatchObject({ status: 'succeeded', since: null });
    expect(firstRow?.sourceModifiedAt).toEqual(RECORDED_MENU_LAST_MODIFIED);
    const votesBefore = await liveSenateVoteNumbers();
    expect(votesBefore).toEqual([9, 50, 73, 225, 228, 241, 242, 244]);

    // A week later the weekly full pass is due; the menu served is an OLDER copy (last modified two
    // days before the trusted one) whose Date header is current: only Last-Modified counts.
    const staleCopy = new Date('2026-09-22T10:00:00.000Z');
    const stale = withDateHeader(menuWithout([244], staleCopy), new Date(START + 8 * DAY_MS));
    const refused = await withDeletesForbidden(
      database.pool,
      ['votes', 'vote_positions', 'legislators', 'legislator_identifiers', 'terms', 'bills'],
      () => runVotes({ at: START + 8 * DAY_MS, routes: new Map([[MENU_119_2, stale]]) }),
    );

    const session2 = sessionStep(refused, 'senate:votes:119-2');
    expect(session2.status).toBe('succeeded');
    expect(session2.error).toBeNull();
    expect(session2.since).toBeInstanceOf(Date);
    expect(session2.counts).toMatchObject({
      removed: 0,
      failed: 1,
      failedByKind: { 'menu-lost-votes': 1 },
    });
    expect(refused.exitCode).toBe(EXIT_CODES.completedWithItemFailures);
    // Everything else still succeeded: the refusal is an item, not a failed step.
    expect(refused.steps.filter((step) => step.status === 'failed')).toEqual([]);

    const rows = await senateRows('senate:votes:119-2');
    const refusedRow = rows.at(-1);
    expect(rows).toHaveLength(2);
    expect(refusedRow).toMatchObject({ status: 'succeeded', error: null });
    expect(refusedRow?.since).not.toBeNull();
    // An untrusted menu stores no Last-Modified and advances no watermark (the Date header, a week
    // later, must not have counted).
    expect(refusedRow?.sourceModifiedAt).toBeNull();
    expect(refusedRow?.watermark).toEqual(RECORDED_MENU_LAST_MODIFIED);
    expect(refusedRow?.counts).toMatchObject({ failed: 1, failedByKind: { 'menu-lost-votes': 1 } });
    // Nothing was marked removed, and the stored votes are exactly as before.
    expect(await liveSenateVoteNumbers()).toEqual(votesBefore);
    // The refusal is not a full pass: the last full pass is still the first run.
    const fullPasses = rows.filter((row) => row.status === 'succeeded' && row.since === null);
    expect(fullPasses.map((row) => row.id)).toEqual([firstRow?.id]);

    // The refusal was logged with its reason and the override that lifts it.
    expect(refused.logs).toContainEqual(
      expect.objectContaining({
        msg: 'Senate menu refused; continuing without marking',
        reason: 'stale-menu',
        override: '--allow-stale-menu',
        scope: 'senate:votes:119-2',
      }),
    );

    // The very next run attempts the full pass again and, with the real menu, completes it.
    const retried = await runVotes({ at: START + 8 * DAY_MS + 2 * HOUR_MS });
    const retriedStep = sessionStep(retried, 'senate:votes:119-2');
    expect(retried.exitCode).toBe(EXIT_CODES.ok);
    expect(retriedStep).toMatchObject({ status: 'succeeded', since: undefined });
    expect(retriedStep.counts).not.toHaveProperty('failedByKind');
    expect(retried.senateMenuRequests.filter((request) => request.url === MENU_119_2)).toEqual([
      { url: MENU_119_2, ifModifiedSince: null },
    ]);
  }, 120_000);

  it('(2) a refused menu never weakens the next comparison; an equal Last-Modified is accepted', async () => {
    await runVotes({ at: START });
    const week = START + 8 * DAY_MS;
    // Two stale copies in a row, the second NEWER than the first but older than the trusted menu.
    const older = new Date('2026-09-20T00:00:00.000Z');
    const newer = new Date('2026-09-22T00:00:00.000Z');
    const one = await runVotes({
      at: week,
      routes: new Map([[MENU_119_2, menuServedAt(older)]]),
    });
    expect(sessionStep(one, 'senate:votes:119-2').counts.failedByKind).toEqual({
      'menu-lost-votes': 1,
    });
    const two = await runVotes({
      at: week + HOUR_MS,
      routes: new Map([[MENU_119_2, menuServedAt(newer)]]),
    });
    // Compared with the last TRUSTED menu (24 Sep), not with the previous fetch (20 Sep): still stale.
    expect(sessionStep(two, 'senate:votes:119-2').counts.failedByKind).toEqual({
      'menu-lost-votes': 1,
    });
    // The same Last-Modified as the trusted menu is not older: accepted, full pass completes.
    const equal = await runVotes({
      at: week + 2 * HOUR_MS,
      routes: new Map([[MENU_119_2, menuServedAt(RECORDED_MENU_LAST_MODIFIED)]]),
    });
    const equalStep = sessionStep(equal, 'senate:votes:119-2');
    expect(equalStep).toMatchObject({ status: 'succeeded', since: undefined });
    expect(equalStep.counts).not.toHaveProperty('failedByKind');
    expect(equal.exitCode).toBe(EXIT_CODES.ok);
  }, 120_000);

  it('(3) the Date header is ignored in both directions', async () => {
    await runVotes({ at: START });
    const week = START + 8 * DAY_MS;
    // Newer Last-Modified, but a Date header from long ago: accepted.
    const newerLastModified = new Date('2026-09-30T00:00:00.000Z');
    const accepted = await runVotes({
      at: week,
      routes: new Map([
        [
          MENU_119_2,
          withDateHeader(menuServedAt(newerLastModified), new Date('2020-01-01T00:00:00Z')),
        ],
      ]),
    });
    expect(sessionStep(accepted, 'senate:votes:119-2').counts).not.toHaveProperty('failedByKind');
    const [, acceptedRow] = await senateRows('senate:votes:119-2');
    expect(acceptedRow?.sourceModifiedAt).toEqual(newerLastModified);
  }, 120_000);

  it('(4) an empty menu is refused with no override, and stores nothing', async () => {
    await runVotes({ at: START });
    const refused = await runVotes({
      at: START + 8 * DAY_MS,
      routes: new Map([[MENU_119_2, emptyMenuServedAt(new Date('2026-10-05T00:00:00Z'))]]),
      options: { allowStaleMenu: true, maxVanishedVotes: 1_000 },
    });
    const step = sessionStep(refused, 'senate:votes:119-2');
    expect(step.counts).toMatchObject({
      removed: 0,
      failed: 1,
      failedByKind: { 'menu-lost-votes': 1 },
    });
    expect(refused.exitCode).toBe(EXIT_CODES.completedWithItemFailures);
    expect(refused.logs).toContainEqual(
      expect.objectContaining({ reason: 'empty-menu', override: null }),
    );
    const rows = await senateRows('senate:votes:119-2');
    expect(rows.at(-1)?.sourceModifiedAt).toBeNull();
    expect(rows.at(-1)?.watermark).toEqual(RECORDED_MENU_LAST_MODIFIED);
    expect(await liveSenateVoteNumbers()).toEqual([9, 50, 73, 225, 228, 241, 242, 244]);
  }, 120_000);

  it('(5) the first run after migration 0002 (no stored Last-Modified) skips the stale check', async () => {
    await runVotes({ at: START });
    // Pre-0002 rows carry no source_modified_at.
    await database.db.update(ingestRuns).set({ sourceModifiedAt: null });
    const run = await runVotes({
      at: START + 8 * DAY_MS,
      routes: new Map([[MENU_119_2, menuServedAt(new Date('2026-09-01T00:00:00Z'))]]),
    });
    const step = sessionStep(run, 'senate:votes:119-2');
    expect(step).toMatchObject({ status: 'succeeded', since: undefined });
    expect(step.counts).not.toHaveProperty('failedByKind');
  }, 120_000);
});

describe('--max-vanished and --allow-stale-menu reach the guard through the seam', () => {
  beforeEach(async () => {
    await seedReferenceData(database.db);
    await loadRecordedMembers(database.db, DELEGATION_BIOGUIDE_IDS);
  });

  const LATER = new Date('2026-10-04T00:00:00.000Z');

  it('(6) the default allows five vanished votes and refuses a sixth', async () => {
    await runVotes({ at: START });
    const five = await runVotes({
      at: START + 8 * DAY_MS,
      routes: new Map([[MENU_119_2, menuWithout(FIVE_VOTES, LATER)]]),
    });
    expect(sessionStep(five, 'senate:votes:119-2').counts).toMatchObject({ removed: 5, failed: 0 });
    expect(await liveSenateVoteNumbers()).toEqual([241, 242, 244]);
  }, 120_000);

  it('(7) six vanished votes are refused by default: nothing marked, exit 3', async () => {
    await runVotes({ at: START });
    const refused = await runVotes({
      at: START + 8 * DAY_MS,
      routes: new Map([[MENU_119_2, menuWithout(SIX_VOTES, LATER)]]),
    });
    const step = sessionStep(refused, 'senate:votes:119-2');
    expect(step.counts).toMatchObject({
      removed: 0,
      failed: 1,
      failedByKind: { 'menu-lost-votes': 1 },
    });
    expect(refused.exitCode).toBe(EXIT_CODES.completedWithItemFailures);
    expect(await liveSenateVoteNumbers()).toEqual([9, 50, 73, 225, 228, 241, 242, 244]);
    // A menu refused only for too many vanished votes is genuine and newer: its timestamps count.
    const rows = await senateRows('senate:votes:119-2');
    expect(rows.at(-1)?.sourceModifiedAt).toEqual(LATER);
    expect(rows.at(-1)?.watermark).toEqual(LATER);
    expect(refused.logs).toContainEqual(
      expect.objectContaining({ reason: 'too-many-vanished', override: '--max-vanished <n>' }),
    );
  }, 120_000);

  it('(8) --max-vanished 6 lets the same six through; --max-vanished 0 refuses even one', async () => {
    await runVotes({ at: START });
    const allowed = await runVotes({
      at: START + 8 * DAY_MS,
      routes: new Map([[MENU_119_2, menuWithout(SIX_VOTES, LATER)]]),
      options: { maxVanishedVotes: 6 },
    });
    expect(sessionStep(allowed, 'senate:votes:119-2').counts).toMatchObject({
      removed: 6,
      failed: 0,
    });
    expect(allowed.exitCode).toBe(EXIT_CODES.ok);
    expect(await liveSenateVoteNumbers()).toEqual([242, 244]);
  }, 120_000);

  it('(9) --max-vanished 0 refuses a single vanished vote', async () => {
    await runVotes({ at: START });
    const refused = await runVotes({
      at: START + 8 * DAY_MS,
      routes: new Map([[MENU_119_2, menuWithout([9], LATER)]]),
      options: { maxVanishedVotes: 0 },
    });
    expect(sessionStep(refused, 'senate:votes:119-2').counts).toMatchObject({
      removed: 0,
      failed: 1,
      failedByKind: { 'menu-lost-votes': 1 },
    });
    expect(await liveSenateVoteNumbers()).toEqual([9, 50, 73, 225, 228, 241, 242, 244]);
  }, 120_000);

  it('(10) --allow-stale-menu completes the pass, marks the vanished vote and stores the older Last-Modified', async () => {
    await runVotes({ at: START });
    const staleCopy = new Date('2026-09-24T15:00:00.000Z');
    const accepted = await runVotes({
      at: START + 8 * DAY_MS,
      routes: new Map([[MENU_119_2, menuWithout([244], staleCopy)]]),
      options: { allowStaleMenu: true },
    });
    const step = sessionStep(accepted, 'senate:votes:119-2');
    expect(step).toMatchObject({ status: 'succeeded', since: undefined });
    expect(step.counts).toMatchObject({ removed: 1, failed: 0 });
    expect(accepted.exitCode).toBe(EXIT_CODES.ok);
    const rows = await senateRows('senate:votes:119-2');
    expect(rows.at(-1)).toMatchObject({ since: null, sourceModifiedAt: staleCopy });
    // The watermark never moves backwards for an older menu.
    expect(rows.at(-1)?.watermark).toEqual(RECORDED_MENU_LAST_MODIFIED);
    expect(await liveSenateVoteNumbers()).toEqual([9, 50, 73, 225, 228, 241, 242]);
  }, 120_000);

  it('(11) the closed session 119-1 is not a full pass and is unaffected by 119-2’s refusal', async () => {
    await runVotes({ at: START });
    const run = await runVotes({
      at: START + 8 * DAY_MS,
      routes: new Map([[MENU_119_2, menuServedAt(new Date('2026-09-20T00:00:00Z'))]]),
    });
    expect(sessionStep(run, 'senate:votes:119-2').counts.failedByKind).toEqual({
      'menu-lost-votes': 1,
    });
    const closed = sessionStep(run, 'senate:votes:119-1');
    expect(closed.status).toBe('succeeded');
    expect(closed.counts).not.toHaveProperty('failedByKind');
    // The closed session sends its conditional request and no full pass.
    const closedRequests = run.senateMenuRequests.filter((request) => request.url === MENU_119_1);
    expect(closedRequests.at(-1)?.ifModifiedSince).not.toBeNull();
    expect(
      run.steps.map((step) => step.scope).filter((scope) => scope.startsWith('senate:')),
    ).toEqual(['senate:votes:119-2', 'senate:votes:119-1']);
  }, 120_000);
});

describe('the 7-day hold cap on the Senate scope, at its exact boundary', () => {
  beforeEach(async () => {
    await seedReferenceData(database.db);
    await loadRecordedMembers(database.db, DELEGATION_BIOGUIDE_IDS);
  });

  /** Vote 241 is dated 2026-09-23; a failure holds the watermark at that day's Eastern midnight. */
  const HOLD = new Date('2026-09-23T04:00:00.000Z');
  const BROKEN_241 = new Map([[rollCallVoteUrl(119, 2, 241).href, serveStatus(500)]]);

  async function failingRunAt(instant: Date) {
    return runVotes({
      at: instant.getTime(),
      clock: frozenClockAt(instant.toISOString()),
      routes: BROKEN_241,
    });
  }

  it('a failing vote holds the watermark at 7 days exactly and expires 1 ms later', async () => {
    // Run 1, three days after the vote: the hold is active and pins the watermark.
    const first = await failingRunAt(new Date(START));
    expect(first.exitCode).toBe(EXIT_CODES.completedWithItemFailures);
    const firstStep = sessionStep(first, 'senate:votes:119-2');
    expect(firstStep.watermark).toEqual(HOLD);
    expect(firstStep.counts).toMatchObject({ failed: 1, inserted: 7 });
    expect(firstStep.counts).not.toHaveProperty('holdsExpired');

    // Exactly 7 days after the hold: still active.
    const atCap = await failingRunAt(new Date(HOLD.getTime() + 7 * DAY_MS));
    const atCapStep = sessionStep(atCap, 'senate:votes:119-2');
    expect(atCapStep.counts).toMatchObject({ failed: 1 });
    expect(atCapStep.counts).not.toHaveProperty('holdsExpired');
    expect(atCapStep.watermark).toEqual(HOLD);

    // One millisecond later it expires: counted, logged, and the watermark moves on.
    const pastCap = await failingRunAt(new Date(HOLD.getTime() + 7 * DAY_MS + 1));
    const pastCapStep = sessionStep(pastCap, 'senate:votes:119-2');
    expect(pastCapStep.counts).toMatchObject({ failed: 1, holdsExpired: 1 });
    expect(pastCapStep.watermark?.getTime()).toBeGreaterThan(HOLD.getTime());
    expect(pastCap.logs).toContainEqual(
      expect.objectContaining({
        msg: 'watermark hold expired',
        scope: 'senate:votes:119-2',
        holds: [{ key: '119-2-00241', at: HOLD.toISOString() }],
      }),
    );
    // The item still fails and still exits 3: expiry stops the hold, it does not hide the failure.
    expect(pastCap.exitCode).toBe(EXIT_CODES.completedWithItemFailures);

    const rows = await senateRows('senate:votes:119-2');
    expect(rows.map((row) => row.status)).toEqual(['succeeded', 'succeeded', 'succeeded']);
    expect(rows.at(-1)?.counts).toMatchObject({ holdsExpired: 1 });
  }, 120_000);

  it('after the hold expired, the weekly full pass is what retries the vote once its cause is fixed', async () => {
    // Run 1 fails 241 at START (the last full pass). Run 2, 8 days after the hold, expires the hold,
    // so the watermark moves past the menu's Last-Modified and the next menu request is a 304.
    await failingRunAt(new Date(START));
    const afterExpiry = new Date(HOLD.getTime() + 8 * DAY_MS);
    await failingRunAt(afterExpiry);
    expect(await liveSenateVoteNumbers()).not.toContain(241);

    // Fixed upstream, but less than a week since the last full pass: an incremental run on a 304 menu
    // has no menu to compare, so it cannot see the missing vote (design P1: "the weekly full pass").
    const incremental = new Date(afterExpiry.getTime() + DAY_MS);
    const quiet = await runVotes({
      at: incremental.getTime(),
      clock: frozenClockAt(incremental.toISOString()),
    });
    expect(quiet.exitCode).toBe(EXIT_CODES.ok);
    expect(
      quiet.senateMenuRequests.filter((request) => request.url === MENU_119_2).at(-1)
        ?.ifModifiedSince,
    ).not.toBeNull();

    // The weekly full pass (7 days after run 1) re-fetches the whole menu and loads it.
    const weekly = new Date(START + 7 * DAY_MS + HOUR_MS);
    const fixed = await runVotes({
      at: weekly.getTime(),
      clock: frozenClockAt(weekly.toISOString()),
    });
    expect(fixed.exitCode).toBe(EXIT_CODES.ok);
    expect(fixed.senateMenuRequests.filter((request) => request.url === MENU_119_2).at(-1)).toEqual(
      { url: MENU_119_2, ifModifiedSince: null },
    );
    expect(await liveSenateVoteNumbers()).toContain(241);
    expect(sessionStep(fixed, 'senate:votes:119-2').counts).not.toHaveProperty('failedByKind');
  }, 120_000);

  it('at START + 20 d the weekly full pass, not --since, re-covers a failure older than the cap: reported at once, not held', async () => {
    await runVotes({ at: START });
    const later = START + 20 * DAY_MS;
    const run = await runVotes({
      at: later,
      clock: frozenClockAt(new Date(later).toISOString()),
      options: { explicitSince: new Date('2026-09-01T00:00:00Z') },
      routes: new Map([[rollCallVoteUrl(119, 2, 241).href, serveStatus(500)]]),
    });
    const step = sessionStep(run, 'senate:votes:119-2');
    expect(step.counts).toMatchObject({ failed: 1, holdsExpired: 1 });
    expect(run.exitCode).toBe(EXIT_CODES.completedWithItemFailures);
    // Not held: the watermark stayed where the first run left it (at the menu's Last-Modified).
    expect(step.watermark).toEqual(RECORDED_MENU_LAST_MODIFIED);
  }, 120_000);
});

describe('an explicit --since reaches the Senate sessions (design §1.5: it re-covers old items once)', () => {
  beforeEach(async () => {
    await seedReferenceData(database.db);
    await loadRecordedMembers(database.db, DELEGATION_BIOGUIDE_IDS);
  });

  it('re-fetches every vote dated on or after it, writes nothing, and never moves the watermark backwards', async () => {
    await runVotes({ at: START });
    const before = await senateRows('senate:votes:119-2');
    const rerun = await runVotes({
      at: START + HOUR_MS,
      options: { explicitSince: new Date('2026-01-01T00:00:00Z') },
    });
    const step = sessionStep(rerun, 'senate:votes:119-2');
    // All eight recorded 119-2 votes are dated 2026-01-05 or later: all eight are fetched and found equal.
    expect(step.counts).toMatchObject({
      fetched: 8,
      unchanged: 8,
      inserted: 0,
      updated: 0,
      failed: 0,
    });
    expect(step.since).toEqual(new Date('2026-01-01T00:00:00Z'));
    const after = await senateRows('senate:votes:119-2');
    expect(after.at(-1)?.since).toEqual(new Date('2026-01-01T00:00:00Z'));
    expect(after.at(-1)?.watermark?.getTime()).toBeGreaterThanOrEqual(
      before.at(-1)?.watermark?.getTime() ?? 0,
    );
    expect(rerun.exitCode).toBe(EXIT_CODES.ok);
  }, 120_000);

  it('an explicit --since fetches both session menus without If-Modified-Since; the next routine run is conditional again', async () => {
    // START: first runs, both full passes.
    await runVotes({ at: START });
    // START + 1 h: the last full pass is an hour old, so both sessions run incrementally; the
    // explicit --since makes both menu requests unconditional (a vote never stored stays "new").
    const withSince = await runVotes({
      at: START + HOUR_MS,
      options: { explicitSince: new Date('2026-01-01T00:00:00Z') },
    });
    expect(withSince.senateMenuRequests).toEqual([
      { url: MENU_119_2, ifModifiedSince: null },
      { url: MENU_119_1, ifModifiedSince: null },
    ]);
    for (const scope of ['senate:votes:119-2', 'senate:votes:119-1']) {
      expect(sessionStep(withSince, scope).since).toEqual(new Date('2026-01-01T00:00:00Z'));
    }
    // START + 2 h, no --since: a routine incremental run sends the last watermark again.
    const routine = await runVotes({ at: START + 2 * HOUR_MS });
    expect(routine.senateMenuRequests.map((request) => request.url)).toEqual([
      MENU_119_2,
      MENU_119_1,
    ]);
    for (const request of routine.senateMenuRequests) {
      expect(request.ifModifiedSince).not.toBeNull();
    }
    expect(routine.exitCode).toBe(EXIT_CODES.ok);
  }, 120_000);
});
