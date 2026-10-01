/**
 * Acceptance tests for `runHouseVotesStep` against real recorded fixtures (AC4, and the
 * implementer's attack list), independent of the implementer's own tests: blanket invariants over
 * the whole delegation rather than one example roll call, a precise millisecond-boundary proof of the
 * stop rule using real recorded dates, a Clerk fallback + in-place upgrade on a roll the existing
 * suite does not touch, and a roll call that fails on *both* transports at once.
 */
import { bills, votePositions, votes } from '@just-us/db';
import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { houseVoteMembersUrl, houseVotesUrl } from '../congress-gov/congress-gov-urls.js';
import { houseVoteListPageSchema } from '../congress-gov/schemas/house-votes.js';
import { clerkRollCallUrl } from '../house-clerk/house-clerk-urls.js';
import {
  DELEGATION_BIOGUIDE_IDS,
  loadRecordedMembers,
  seedReferenceData,
} from '../testing/federal-database.js';
import { readJsonFixture } from '../testing/federal-fixtures.js';
import {
  createFederalHarness,
  type FederalHarness,
  federalOptions,
} from '../testing/federal-harness.js';
import { useIsolatedTestDatabase } from '../testing/isolated-test-database.js';
import { HOUSE_VOTE_LAG_ALLOWANCE_MS, runHouseVotesStep } from './house-votes-step.js';
import type { FederalDependencies } from './step-runner.js';

const database = useIsolatedTestDatabase();

/**
 * The stop rule applies to ordered lists only (an unordered list, like the recorded one, is walked
 * to its end), so session 2's recorded items are served as one descending page: 306, 123, 100, 1.
 */
async function withDescendingSessionTwo(harness: FederalHarness): Promise<FederalDependencies> {
  const recorded = await readJsonFixture(
    houseVotesUrl(119, 2, { offset: 0, limit: 250 }),
    houseVoteListPageSchema,
  );
  const descending = recorded.value.houseRollCallVotes.toSorted(
    (left, right) => right.rollCallNumber - left.rollCallNumber,
  );
  return {
    ...harness.deps,
    congressGov: {
      ...harness.deps.congressGov,
      getHouseVotePage: (congress, session, offset) =>
        session === 2
          ? Promise.resolve({
              ...recorded,
              value: { houseRollCallVotes: descending, pagination: { count: descending.length } },
            })
          : harness.deps.congressGov.getHouseVotePage(congress, session, offset),
    },
  };
}

async function trackDelegation(): Promise<ReadonlyMap<string, string>> {
  await seedReferenceData(database.db);
  return loadRecordedMembers(database.db, DELEGATION_BIOGUIDE_IDS);
}

describe('runHouseVotesStep: blanket invariants over the whole delegation (AC4)', () => {
  it('keys every position by a resolved, bioguide-shaped Indiana legislator id, never anyone else', async () => {
    const legislatorIds = await trackDelegation();
    const knownIds = new Set(legislatorIds.values());
    await runHouseVotesStep(
      createFederalHarness(database.db).deps,
      federalOptions({ only: 'votes' }),
    );
    const positions = await database.db
      .select({ voterKey: votePositions.voterKey, legislatorId: votePositions.legislatorId })
      .from(votePositions);
    expect(positions.length).toBeGreaterThan(0);
    for (const position of positions) {
      expect(position.voterKey).toMatch(/^[A-Z]\d{6}$/);
      expect(position.legislatorId).not.toBeNull();
      expect(knownIds.has(position.legislatorId ?? '')).toBe(true);
    }
  });

  it('creates a partial (unhydrated) bill for every vote that references one', async () => {
    await trackDelegation();
    await runHouseVotesStep(
      createFederalHarness(database.db).deps,
      federalOptions({ only: 'votes' }),
    );
    const linked = await database.db
      .select({ id: bills.id, detailFetchedAt: bills.detailFetchedAt, title: bills.title })
      .from(bills)
      .innerJoin(votes, eq(votes.billId, bills.id));
    expect(linked.length).toBeGreaterThan(0);
    expect(linked.every((bill) => bill.detailFetchedAt === null)).toBe(true);
    expect(linked.every((bill) => bill.title.trim().length > 0)).toBe(true);
  });
});

describe('runHouseVotesStep: the stop rule at the exact millisecond boundary (real dates, roll 119-2-123, descending list)', () => {
  const rollStartDate = new Date('2026-04-17T01:22:00-04:00');
  const rollUpdateDate = new Date('2026-04-18T01:09:14-04:00'); // the list item's real updateDate

  async function seedKnownUnchangedRoll123(sessionId: string): Promise<void> {
    await database.db.insert(votes).values({
      level: 'federal',
      chamber: 'house',
      source: 'congress_gov',
      sourceId: '119-2-123',
      sessionId,
      rollCallNumber: 123,
      congressSession: 2,
      votedOn: '2026-04-17',
      question: 'On Passage',
      result: 'Passed',
      sourceUpdatedAt: rollUpdateDate,
    });
  }

  it('stops before requesting older rolls once a known-unchanged vote is exactly past the allowance', async () => {
    await trackDelegation();
    const harness = createFederalHarness(database.db);
    const sessionId = await harness.deps.writer.ensureCongressSession(119);
    await seedKnownUnchangedRoll123(sessionId);
    const since = new Date(rollStartDate.getTime() + 1 + HOUSE_VOTE_LAG_ALLOWANCE_MS);

    await runHouseVotesStep(
      await withDescendingSessionTwo(harness),
      federalOptions({ only: 'votes', explicitSince: since }),
    );

    // Rolls 100 and 1 are numerically smaller than 123, so the descending walk reaches them only if
    // it does not stop at 123.
    const requested = harness.replay.requestedUrls;
    expect(requested).not.toContain(houseVoteMembersUrl(119, 2, 100).href);
    expect(requested).not.toContain(houseVoteMembersUrl(119, 2, 1).href);
  });

  it('keeps walking past the same vote when it is one millisecond inside the allowance', async () => {
    await trackDelegation();
    const harness = createFederalHarness(database.db);
    const sessionId = await harness.deps.writer.ensureCongressSession(119);
    await seedKnownUnchangedRoll123(sessionId);
    const since = new Date(rollStartDate.getTime() - 1 + HOUSE_VOTE_LAG_ALLOWANCE_MS);

    await runHouseVotesStep(
      await withDescendingSessionTwo(harness),
      federalOptions({ only: 'votes', explicitSince: since }),
    );

    const requested = harness.replay.requestedUrls;
    expect(requested).toContain(houseVoteMembersUrl(119, 2, 100).href);
    expect(requested).toContain(houseVoteMembersUrl(119, 2, 1).href);
  });
});

describe('runHouseVotesStep: Clerk fallback and in-place upgrade on roll 119-2-123', () => {
  it('falls back to the Clerk when /members fails, then upgrades the same row in place once Congress.gov recovers', async () => {
    await trackDelegation();
    const faults = new Map([[houseVoteMembersUrl(119, 2, 123).href, 500]]);
    const first = createFederalHarness(database.db, { faults });
    const firstReports = await runHouseVotesStep(first.deps, federalOptions({ only: 'votes' }));
    expect(
      firstReports.find((report) => report.scope === 'federal:votes:119-2')?.counts,
    ).toMatchObject({ fallback: 1, failed: 0 });
    const [fromClerk] = await database.db
      .select()
      .from(votes)
      .where(eq(votes.sourceId, '119-2-123'));
    expect(fromClerk).toMatchObject({ source: 'congress_gov', sourceUpdatedAt: null });

    const healthy = createFederalHarness(database.db);
    const upgradedReports = await runHouseVotesStep(
      healthy.deps,
      federalOptions({ only: 'votes', explicitSince: new Date('2026-04-10T00:00:00Z') }),
    );
    expect(
      upgradedReports.find((report) => report.scope === 'federal:votes:119-2')?.counts,
    ).toMatchObject({ updated: 1 });
    const [fromHouseVote] = await database.db
      .select()
      .from(votes)
      .where(eq(votes.sourceId, '119-2-123'));
    expect(fromHouseVote?.id).toBe(fromClerk?.id); // upgraded in place, not a new row
    expect(fromHouseVote?.sourceUpdatedAt).not.toBeNull();
  });
});

describe('runHouseVotesStep: a roll call that fails on both transports at once', () => {
  it('counts it as one failed item and still loads every other roll in the same session', async () => {
    await trackDelegation();
    const faults = new Map([
      [houseVoteMembersUrl(119, 2, 100).href, 500],
      [clerkRollCallUrl(2026, 100).href, 500],
    ]);
    const harness = createFederalHarness(database.db, { faults });
    const reports = await runHouseVotesStep(harness.deps, federalOptions({ only: 'votes' }));
    const session2 = reports.find((report) => report.scope === 'federal:votes:119-2');
    expect(session2?.status).toBe('succeeded'); // an item failure never fails the step
    expect(session2?.counts).toMatchObject({ failed: 1 });
    const loaded = await database.db.select({ sourceId: votes.sourceId }).from(votes);
    // The other session-2 rolls (1, 123, 306) still loaded; only 100 is missing.
    expect(loaded.map((vote) => vote.sourceId)).not.toContain('119-2-100');
    expect(loaded.map((vote) => vote.sourceId).toSorted()).toEqual(
      expect.arrayContaining(['119-2-1', '119-2-123', '119-2-306']),
    );
  });
});
