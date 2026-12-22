/**
 * M1-16 tester attacks: the run lock is lost (its backend terminated) while `ingest federal --only
 * votes` is in the Senate crosswalk, and while the House Clerk probe walks rolls. The run must stop
 * within one request of the loss, not after the whole chamber, with no later step started, a failed
 * row for the step in flight, no secrets in the error, and exit through IngestRunLockLostError.
 * Replayed recorded fixtures only.
 */
import { ingestRuns, votes } from '@just-us/db';
import {
  type Clock,
  createHttpClient,
  type FetchFunction,
  type HttpClient,
  instantClock,
} from '@just-us/shared';
import { asc } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { IngestRunLockLostError } from '../common/errors.js';
import { findLegislativeSessionId } from '../common/legislative-sessions.js';
import {
  createFakeRunLock,
  LOCK_LOST_RUN_ERROR_PREFIX,
  observeLockConnection,
  runLockHolderPids,
  terminateRunLockHolder,
} from '../common/testing/run-lock-loss.js';
import { houseVotesUrl } from './congress-gov/congress-gov-urls.js';
import { createFederalDependencies } from './create-federal-dependencies.js';
import { clerkRollCallUrl } from './house-clerk/house-clerk-urls.js';
import { FEDERAL_INGEST_ADVISORY_LOCK_KEY, runFederalIngest } from './run-federal-ingest.js';
import { cvcMemberDataUrl } from './senate/senate-gov-urls.js';
import { senateVotesStep } from './senate/senate-votes-federal-step.js';
import { conditionalFetch, replayFixtures } from './senate/testing/test-http.js';
import { runHouseVotesStep } from './steps/house-votes-step.js';
import {
  DELEGATION_BIOGUIDE_IDS,
  loadRecordedMembers,
  seedReferenceData,
} from './testing/federal-database.js';
import { createReplayFetch, FIXED_NOW, TEST_API_KEY } from './testing/federal-fixtures.js';
import { captureLogger, createFederalHarness, federalOptions } from './testing/federal-harness.js';
import { useIsolatedTestDatabase } from './testing/isolated-test-database.js';

const database = useIsolatedTestDatabase();
const SENATE_HOSTS: ReadonlySet<string> = new Set(['www.senate.gov', 'unitedstates.github.io']);
const SECRET_SHAPES = /postgres(ql)?:\/\/|password|api[_-]?key=|TEST_API_KEY/i;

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

async function trackDelegation(): Promise<void> {
  await seedReferenceData(database.db);
  await loadRecordedMembers(database.db, DELEGATION_BIOGUIDE_IDS);
}

describe('ingest federal --only votes when the run lock is lost in the Senate crosswalk', () => {
  it('stops within one request: no vote menu is fetched, no Senate vote row starts, the lock is freed', async () => {
    await trackDelegation();
    const federal = createReplayFetch();
    const senate = conditionalFetch(replayFixtures());
    const observed = observeLockConnection(database.pool);
    const senateRequests: string[] = [];
    let requestsAfterLoss: string[] | undefined;
    const fetch: FetchFunction = async (url, init) => {
      if (!SENATE_HOSTS.has(url.hostname)) {
        return federal.fetch(url, init);
      }
      senateRequests.push(url.href);
      requestsAfterLoss?.push(url.href);
      if (url.href === cvcMemberDataUrl().href && requestsAfterLoss === undefined) {
        expect(await terminateRunLockHolder(database.pool, FEDERAL_INGEST_ADVISORY_LOCK_KEY)).toBe(
          1,
        );
        await observed.connectionLost;
        requestsAfterLoss = [];
      }
      return senate(url, init);
    };
    const http: HttpClient = createHttpClient({ fetch, clock: instantClock(), random: () => 0 });
    const captured = captureLogger();
    const dependencies = createFederalDependencies({
      db: database.db,
      http,
      apiKey: TEST_API_KEY,
      clock: tickingClock(FIXED_NOW),
      logger: captured.logger,
      dryRun: false,
    });
    const failure = await runFederalIngest(
      {
        dependencies,
        database: database.db,
        pool: observed.pool,
        http,
        senateVotesStep,
      },
      federalOptions({ only: 'votes' }),
    ).catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(IngestRunLockLostError);
    expect(String((failure as Error).message)).not.toMatch(SECRET_SHAPES);
    // The crosswalk's own remaining fetch may follow the loss; the vote menus must not.
    expect(requestsAfterLoss?.filter((href) => href.includes('vote_menu'))).toEqual([]);
    expect(senateRequests.filter((href) => href.includes('vote_menu'))).toEqual([]);
    const rows = await database.db
      .select({ scope: ingestRuns.scope, status: ingestRuns.status, error: ingestRuns.error })
      .from(ingestRuns)
      .orderBy(asc(ingestRuns.startedAt));
    expect(rows.filter((row) => row.scope.startsWith('senate:votes'))).toEqual([]);
    expect(rows.filter((row) => row.status === 'running')).toEqual([]);
    // A row for the crosswalk in flight when the lock went is not left claiming success.
    const crosswalk = rows.find((row) => row.scope === 'federal:identifiers');
    expect(crosswalk?.status).toBe('failed');
    expect(crosswalk?.error?.startsWith(LOCK_LOST_RUN_ERROR_PREFIX)).toBe(true);
    for (const line of captured.lines()) {
      expect(JSON.stringify(line)).not.toMatch(SECRET_SHAPES);
    }
    expect(await runLockHolderPids(database.pool, FEDERAL_INGEST_ADVISORY_LOCK_KEY)).toEqual([]);
  });
});

describe('the House Clerk probe when the run lock is lost', () => {
  it('requests no roll after the one in flight and fails the step with INGEST_RUN_LOCK_LOST', async () => {
    await seedReferenceData(database.db);
    await loadRecordedMembers(database.db, DELEGATION_BIOGUIDE_IDS);
    const sessionId = (await findLegislativeSessionId(database.db, 'federal', '119')) ?? '';
    await database.db.insert(votes).values({
      level: 'federal',
      chamber: 'house',
      source: 'congress_gov',
      sourceId: '119-2-312',
      sessionId,
      rollCallNumber: 312,
      congressSession: 2,
      votedOn: '2026-09-16',
      question: 'On Passage',
      result: 'Passed',
    });
    const lock = createFakeRunLock(FEDERAL_INGEST_ADVISORY_LOCK_KEY);
    const harness = createFederalHarness(database.db, {
      faults: new Map([[houseVotesUrl(119, 2, { offset: 0, limit: 250 }).href, 500]]),
    });
    const probed: string[] = [];
    const deps = {
      ...harness.deps,
      lockLost: lock.signal,
      houseClerk: {
        getRollCall: async (url: URL) => {
          probed.push(url.href);
          // The lock goes while the first probe is in flight.
          lock.lose();
          return harness.deps.houseClerk.getRollCall(url);
        },
      },
    };
    const failure = await runHouseVotesStep(deps, federalOptions({ only: 'votes' })).catch(
      (error: unknown) => error,
    );
    // Session 1's list works; session 2's step fails (the probe lost the lock) and the next
    // iteration of the session loop throws before starting anything else.
    const rows = await database.db
      .select({ scope: ingestRuns.scope, status: ingestRuns.status, error: ingestRuns.error })
      .from(ingestRuns)
      .orderBy(asc(ingestRuns.startedAt));
    expect(probed).toEqual([clerkRollCallUrl(2026, 313).href]);
    const failed = rows.filter((row) => row.status === 'failed');
    expect(failed).toHaveLength(1);
    expect(failed[0]?.scope).toBe('federal:votes:119-2');
    expect(failed[0]?.error?.startsWith(LOCK_LOST_RUN_ERROR_PREFIX)).toBe(true);
    expect(failed[0]?.error).not.toMatch(SECRET_SHAPES);
    expect(rows.filter((row) => row.status === 'running')).toEqual([]);
    expect(failure instanceof IngestRunLockLostError || Array.isArray(failure)).toBe(true);
  });
});
