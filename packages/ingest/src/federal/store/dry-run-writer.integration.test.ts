import { bills, ingestRuns, legislativeSessions, votes } from '@just-us/db';
import type { HttpSuccess } from '@just-us/shared';
import { describe, expect, it } from 'vitest';
import { DRY_RUN_SESSION_ID } from '../../common/dry-run.js';
import { findLegislativeSessionId } from '../../common/legislative-sessions.js';
import type { CongressGovClient } from '../congress-gov/congress-gov-client.js';
import type { HouseVoteListPage } from '../congress-gov/schemas/house-votes.js';
import { runBillsStep } from '../steps/bills-step.js';
import { runHouseVotesStep } from '../steps/house-votes-step.js';
import type { FederalDependencies } from '../steps/step-runner.js';
import { seedReferenceData, snapshotTable } from '../testing/federal-database.js';
import { createFederalHarness, federalOptions } from '../testing/federal-harness.js';
import { useIsolatedTestDatabase } from '../testing/isolated-test-database.js';

const database = useIsolatedTestDatabase();
/** A past congress: the seed creates the 119th's session row only. */
const CONGRESS_WITHOUT_SESSION_ROW = 118;
const TOUCHED_TABLES = [legislativeSessions, ingestRuns, bills, votes] as const;

/** No 118th-Congress list is recorded; an empty one leaves only the session-scoped reads to test. */
const EMPTY_HOUSE_VOTE_PAGE: HttpSuccess<HouseVoteListPage> = {
  value: { houseRollCallVotes: [], pagination: { count: 0 } },
  meta: {
    endpoint: 'GET https://api.congress.gov/v3/house-vote/118',
    status: 200,
    headers: {},
    fetchedAt: '2026-09-26T12:00:00.000Z',
    bodySha256: null,
    bodyBytes: 0,
    attempts: 1,
    totalDurationMs: 0,
  },
};

function withEmptyHouseVoteLists(deps: FederalDependencies): FederalDependencies {
  const congressGov: CongressGovClient = {
    ...deps.congressGov,
    getHouseVotePage: () => Promise.resolve(EMPTY_HOUSE_VOTE_PAGE),
  };
  return { ...deps, congressGov };
}

async function snapshotTouchedTables(): Promise<readonly (readonly unknown[])[]> {
  return Promise.all(TOUCHED_TABLES.map((table) => snapshotTable(database.db, table)));
}

describe('createDryRunFederalWriter: a congress with no session row', () => {
  it('answers the stored session id when there is one, else the nil UUID, and creates no row', async () => {
    await seedReferenceData(database.db);
    const { writer } = createFederalHarness(database.db, { dryRun: true }).deps;
    const stored = await findLegislativeSessionId(database.db, 'federal', '119');
    expect(stored).not.toBeNull();
    expect(await writer.ensureCongressSession(119)).toBe(stored);
    expect(await writer.ensureCongressSession(CONGRESS_WITHOUT_SESSION_ROW)).toBe(
      DRY_RUN_SESSION_ID,
    );
    expect(DRY_RUN_SESSION_ID).toBe('00000000-0000-0000-0000-000000000000');
    expect(
      await findLegislativeSessionId(database.db, 'federal', String(CONGRESS_WITHOUT_SESSION_ROW)),
    ).toBeNull();
  });

  it('runs the bills and votes steps against it (session-scoped reads included) and writes nothing', async () => {
    await seedReferenceData(database.db);
    const before = await snapshotTouchedTables();
    const harness = createFederalHarness(database.db, { dryRun: true });
    const deps = withEmptyHouseVoteLists(harness.deps);
    const options = federalOptions({
      congress: CONGRESS_WITHOUT_SESSION_ROW,
      dryRun: true,
      // A budget makes the bills step read its hydration candidates by session too.
      hydrationBudget: 1,
    });

    const billsReport = await runBillsStep(deps, { ...options, only: 'bills' });
    const voteReports = await runHouseVotesStep(deps, { ...options, only: 'votes' });

    expect(
      [billsReport, ...voteReports].map((report) => [report.scope, report.status, report.error]),
    ).toEqual([
      ['federal:bills:118', 'succeeded', null],
      ['federal:votes:118-1', 'succeeded', null],
      ['federal:votes:118-2', 'succeeded', null],
    ]);
    expect(await snapshotTouchedTables()).toEqual(before);
  });
});
