/**
 * Tester (M1-13 AC3), derived from the card and design §3.5 / M1-12 §12: options go through parseFederalOptions
 * exactly as the CLI builds them; `--refresh` yields a full pass whatever else is given; hold clearing.
 * (copied harness from the implementer's refresh test: same recorded fixtures, no new ones)
 * * closed sessions included, through the production seam (`runFederalIngest` with `senateVotesStep`,
 * options as `parseFederalOptions` builds them) over replayed senate.gov fixtures. A forced pass is
 * an ordinary full pass: menu unconditional, every listed vote re-fetched and hash-compared, the row
 * written with `since` null and no `retriedKeys`, so it also clears an expired hold (M1-12 §12).
 */
import { ingestRuns, votes } from '@just-us/db';
import { type Clock, createHttpClient, type FetchFunction, instantClock } from '@just-us/shared';
import { and, asc, eq, isNull } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { type ExpiredHoldRun, unresolvedExpiredHolds } from '../../qa/unresolved-expired-holds.js';
import { createFederalDependencies } from '../create-federal-dependencies.js';
import { type FederalIngestOptions, parseFederalOptions } from '../federal-options.js';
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

function cliOptions(bag: Readonly<Record<string, unknown>>): FederalIngestOptions {
  const parsed = parseFederalOptions(bag, new Date(START));
  if (!parsed.ok) {
    throw parsed.error;
  }
  return parsed.value;
}

describe('ingest federal --refresh (tester): mode, holds and flag interactions', () => {
  beforeEach(async () => {
    await seedReferenceData(database.db);
    await loadRecordedMembers(database.db, DELEGATION_BIOGUIDE_IDS);
  });

  it('--refresh with an explicit --since is still a full pass: since null, no retriedKeys, unconditional menu', async () => {
    await runVotes({ at: START });
    const refreshed = await runVotes({
      at: START + HOUR_MS,
      options: cliOptions({ only: 'votes', refresh: true, since: '2026-09-20' }),
    });
    expect(refreshed.exitCode).toBe(EXIT_CODES.ok);
    for (const [scope, menu] of [
      [SCOPE_119_2, MENU_119_2],
      [SCOPE_119_1, MENU_119_1],
    ] as const) {
      const latest = (await rowsOf(scope)).at(-1);
      expect(latest?.since, scope).toBeNull();
      expect(latest?.counts, scope).not.toHaveProperty('retriedKeys');
      expect(menuRequests(refreshed, menu).at(-1)?.ifModifiedSince, scope).toBeNull();
    }
  }, 120_000);

  it('a plain --since run whose retry fails again leaves the expired hold on record; --refresh clears it', async () => {
    const broken = await runVotes({
      at: START,
      routes: new Map([[VOTE_119_1_00015, serveStatus(500)]]),
    });
    expect(sessionStep(broken, SCOPE_119_1).counts).toMatchObject({ failed: 1, holdsExpired: 1 });
    // --since again, vote still failing: the item was retried but failed, so nothing resolves.
    const stillBroken = await runVotes({
      at: START + HOUR_MS,
      routes: new Map([[VOTE_119_1_00015, serveStatus(500)]]),
      options: cliOptions({ only: 'votes', since: '2026-09-20' }),
    });
    expect(stillBroken.exitCode).not.toBe(EXIT_CODES.ok);
    expect((await holdsOnRecord(SCOPE_119_1)).count).toBe(1);
    // A routine run with a 304 menu (no vote request) does not resolve it either.
    await runVotes({ at: START + 2 * HOUR_MS });
    expect((await holdsOnRecord(SCOPE_119_1)).count).toBe(1);
    // A full pass does.
    const refreshed = await runVotes({
      at: START + 3 * HOUR_MS,
      options: cliOptions({ only: 'votes', refresh: true }),
    });
    expect(refreshed.exitCode).toBe(EXIT_CODES.ok);
    expect(await holdsOnRecord(SCOPE_119_1)).toEqual({ count: 0, oldestAt: null });
  }, 120_000);

  it('a failed --refresh (vote still 500) writes a failed-item run that clears nothing and deletes nothing', async () => {
    await runVotes({ at: START });
    const storedBefore = await liveSenateVotes(1);
    const refreshed = await runVotes({
      at: START + HOUR_MS,
      routes: new Map([[VOTE_119_1_00015, serveStatus(500)]]),
      options: cliOptions({ only: 'votes', refresh: true }),
    });
    expect(refreshed.exitCode).not.toBe(EXIT_CODES.ok);
    // Never deleted: every stored vote is still live (a fetch failure must not mark it removed).
    expect(await liveSenateVotes(1)).toEqual(storedBefore);
  }, 120_000);

  it('--refresh is rejected with --only members or bills, and parses to refreshSenateSessions otherwise', () => {
    for (const only of ['members', 'bills']) {
      const parsed = parseFederalOptions({ only, refresh: true }, new Date(START));
      expect(parsed.ok).toBe(false);
    }
    expect(cliOptions({ refresh: true }).refreshSenateSessions).toBe(true);
    expect(cliOptions({ only: 'votes', refresh: true }).refreshSenateSessions).toBe(true);
    expect(cliOptions({}).refreshSenateSessions).toBeUndefined();
  });
});
