/**
 * The production Senate step through `ingest federal --only votes` (M1-08 U1): the crosswalk once,
 * then both 119th sessions newest first, inside the federal advisory lock, over replayed
 * Congress.gov, House Clerk, senate.gov and congress-legislators fixtures.
 */
import { ingestRuns, legislatorIdentifiers, votePositions, votes } from '@just-us/db';
import {
  type Clock,
  createHttpClient,
  type FetchFunction,
  type HttpClient,
  instantClock,
} from '@just-us/shared';
import { and, asc, eq, isNotNull } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { withTryAdvisoryLock } from '../../common/advisory-lock.js';
import { IngestAlreadyRunningError } from '../../common/errors.js';
import { createFederalDependencies } from '../create-federal-dependencies.js';
import {
  EXIT_CODES,
  FEDERAL_INGEST_ADVISORY_LOCK_KEY,
  runFederalIngest,
} from '../run-federal-ingest.js';
import {
  DELEGATION_BIOGUIDE_IDS,
  loadRecordedMembers,
  seedReferenceData,
} from '../testing/federal-database.js';
import { createReplayFetch, FIXED_NOW, TEST_API_KEY } from '../testing/federal-fixtures.js';
import { captureLogger, federalOptions } from '../testing/federal-harness.js';
import { useIsolatedTestDatabase } from '../testing/isolated-test-database.js';
import { cvcMemberDataUrl } from './senate-gov-urls.js';
import { senateVotesStep } from './senate-votes-federal-step.js';
import { conditionalFetch, replayFixtures } from './testing/test-http.js';

const database = useIsolatedTestDatabase();
const SENATE_HOSTS: ReadonlySet<string> = new Set(['www.senate.gov', 'unitedstates.github.io']);
const CVC_REDIRECT: FetchFunction = () =>
  Promise.resolve(
    new Response(null, {
      status: 302,
      headers: {
        location:
          'https://www.senate.gov/pagelayout/general/one_item_and_teasers/file_not_found.htm',
      },
    }),
  );

/** A clock that moves one second per reading, so each run row has its own started_at. */
function tickingClock(start: number): Clock {
  let current = start;
  return {
    now: () => {
      current += 1_000;
      return current;
    },
    sleep: () => Promise.resolve(),
  };
}

/** Every recorded host, Senate requests through the server-faithful If-Modified-Since emulation. */
function replayEverything(options: { readonly cvcRedirects?: boolean } = {}): {
  readonly http: HttpClient;
  readonly senateRequests: () => readonly string[];
} {
  const federal = createReplayFetch();
  const senate = conditionalFetch(replayFixtures());
  const senateRequests: string[] = [];
  const fetch: FetchFunction = (url, init) => {
    if (!SENATE_HOSTS.has(url.hostname)) {
      return federal.fetch(url, init);
    }
    senateRequests.push(url.href);
    if (options.cvcRedirects === true && url.href === cvcMemberDataUrl().href) {
      return CVC_REDIRECT(url, init);
    }
    return senate(url, init);
  };
  return {
    http: createHttpClient({ fetch, clock: instantClock(), random: () => 0 }),
    senateRequests: () => [...senateRequests],
  };
}

async function trackDelegation(): Promise<void> {
  await seedReferenceData(database.db);
  await loadRecordedMembers(database.db, DELEGATION_BIOGUIDE_IDS);
}

function runVotes(
  options: { readonly dryRun?: boolean; readonly cvcRedirects?: boolean } = {},
  clock: Clock = tickingClock(FIXED_NOW),
) {
  const replay = replayEverything(options);
  const captured = captureLogger();
  const dependencies = createFederalDependencies({
    db: database.db,
    http: replay.http,
    apiKey: TEST_API_KEY,
    clock,
    logger: captured.logger,
    dryRun: options.dryRun ?? false,
  });
  return {
    replay,
    logs: captured.lines,
    run: () =>
      runFederalIngest(
        {
          dependencies,
          database: database.db,
          pool: database.pool,
          http: replay.http,
          senateVotesStep,
        },
        federalOptions({ only: 'votes', dryRun: options.dryRun ?? false }),
      ),
  };
}

async function tableCounts(): Promise<readonly number[]> {
  return Promise.all(
    [ingestRuns, votes, votePositions, legislatorIdentifiers].map(
      async (table) => (await database.db.select().from(table)).length,
    ),
  );
}

describe('senateVotesStep through runFederalIngest', () => {
  it('runs the crosswalk once, then 119-2 and 119-1 newest first, loading Indiana positions', async () => {
    await trackDelegation();
    const { run } = runVotes();
    const report = await run();

    expect(report.steps.map((step) => [step.scope, step.status])).toEqual([
      ['federal:votes:119-1', 'succeeded'],
      ['federal:votes:119-2', 'succeeded'],
      ['federal:identifiers', 'succeeded'],
      ['senate:votes:119-2', 'succeeded'],
      ['senate:votes:119-1', 'succeeded'],
    ]);
    expect(report.exitCode).toBe(EXIT_CODES.ok);
    const senateRows = await database.db
      .select({ source: ingestRuns.source, scope: ingestRuns.scope })
      .from(ingestRuns)
      .where(eq(ingestRuns.source, 'senate_gov'))
      .orderBy(asc(ingestRuns.startedAt));
    expect(senateRows.map((row) => row.scope)).toEqual([
      'federal:identifiers',
      'senate:votes:119-2',
      'senate:votes:119-1',
    ]);
    // Padded to FederalRunCounts: relinked stays in ingest_runs only.
    const session2 = report.steps.find((step) => step.scope === 'senate:votes:119-2');
    expect(session2?.counts).toMatchObject({ fetched: 8, inserted: 8, unresolved: 0, hydrated: 0 });
    expect(session2?.counts).not.toHaveProperty('relinked');

    // Both senators resolve in both sessions.
    const senatePositions = await database.db
      .select({
        session: votes.congressSession,
        voterKey: votePositions.voterKey,
        legislatorId: votePositions.legislatorId,
      })
      .from(votePositions)
      .innerJoin(votes, eq(votes.id, votePositions.voteId))
      .where(eq(votes.source, 'senate_gov'));
    expect(new Set(senatePositions.map((position) => position.session))).toEqual(new Set([1, 2]));
    expect(senatePositions.every((position) => position.legislatorId !== null)).toBe(true);
    expect(new Set(senatePositions.map((position) => position.voterKey))).toEqual(
      new Set(['S391', 'S429']),
    );
  });

  it('a failing crosswalk does not stop the sessions: they resolve against the stored identifiers', async () => {
    await trackDelegation();
    await runVotes().run();
    const second = await runVotes(
      { cvcRedirects: true },
      tickingClock(FIXED_NOW + 3_600_000),
    ).run();
    expect(second.steps.map((step) => [step.scope, step.status])).toEqual([
      ['federal:votes:119-1', 'succeeded'],
      ['federal:votes:119-2', 'succeeded'],
      ['federal:identifiers', 'failed'],
      ['senate:votes:119-2', 'succeeded'],
      ['senate:votes:119-1', 'succeeded'],
    ]);
    expect(second.exitCode).toBe(EXIT_CODES.stepFailed);
    const resolved = await database.db
      .select({ id: votePositions.id })
      .from(votePositions)
      .innerJoin(votes, eq(votes.id, votePositions.voteId))
      .where(and(eq(votes.source, 'senate_gov'), isNotNull(votePositions.legislatorId)));
    expect(resolved.length).toBeGreaterThan(0);
  });

  it('a dry run fetches and plans the Senate too, and writes nothing', async () => {
    await trackDelegation();
    await runVotes().run();
    const before = await tableCounts();
    const dry = runVotes({ dryRun: true }, tickingClock(FIXED_NOW + 3_600_000));
    const report = await dry.run();
    expect(report.steps.map((step) => step.scope)).toContain('senate:votes:119-2');
    expect(dry.replay.senateRequests().length).toBeGreaterThan(0);
    expect(await tableCounts()).toEqual(before);
  });

  it('a second concurrent run is refused before writing anything', async () => {
    await trackDelegation();
    const before = await tableCounts();
    const failure = await withTryAdvisoryLock(database.pool, FEDERAL_INGEST_ADVISORY_LOCK_KEY, () =>
      runVotes()
        .run()
        .catch((error: unknown) => error),
    );
    expect(failure).toBeInstanceOf(IngestAlreadyRunningError);
    expect(await tableCounts()).toEqual(before);
  });
});
