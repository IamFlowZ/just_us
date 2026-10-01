import { bills, votePositions, votes } from '@just-us/db';
import { eq, isNotNull } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { findLegislativeSessionId } from '../../common/legislative-sessions.js';
import { houseVoteMembersUrl } from '../congress-gov/congress-gov-urls.js';
import { houseVoteMemberVotesSchema } from '../congress-gov/schemas/house-votes.js';
import { clerkRollCallUrl } from '../house-clerk/house-clerk-urls.js';
import { clerkRollCallSchema } from '../house-clerk/roll-call-schema.js';
import { mapClerkRollCall } from '../mappers/clerk-roll-call-mapper.js';
import { mapHouseVote } from '../mappers/house-vote-mapper.js';
import type { MappedVote } from '../mappers/vote-common.js';
import {
  DELEGATION_BIOGUIDE_IDS,
  loadRecordedMembers,
  seedReferenceData,
  snapshotTable,
} from '../testing/federal-database.js';
import { readJsonFixture, readXmlFixture } from '../testing/federal-fixtures.js';
import { useIsolatedTestDatabase } from '../testing/isolated-test-database.js';
import { createFederalReader } from './federal-reader.js';
import { ensurePartialBill, loadVote } from './vote-loader.js';

const database = useIsolatedTestDatabase();

async function setUp(): Promise<{
  readonly sessionId: string;
  readonly legislatorIds: ReadonlyMap<string, string>;
}> {
  await seedReferenceData(database.db);
  const legislatorIds = await loadRecordedMembers(database.db, DELEGATION_BIOGUIDE_IDS);
  return {
    sessionId: (await findLegislativeSessionId(database.db, 'federal', '119')) ?? '',
    legislatorIds,
  };
}

async function houseVote(
  roll: number,
  sessionId: string,
  legislatorIds: ReadonlyMap<string, string>,
): Promise<MappedVote> {
  const success = await readJsonFixture(
    houseVoteMembersUrl(119, 2, roll),
    houseVoteMemberVotesSchema,
  );
  return mapHouseVote(
    { value: success.value.houseRollCallVoteMemberVotes, meta: success.meta },
    {
      sessionId,
      legislatorIds,
      stateCode: 'IN',
      requested: { congress: 119, session: 2, rollCallNumber: roll },
    },
  );
}

async function clerkVote(
  roll: number,
  sessionId: string,
  legislatorIds: ReadonlyMap<string, string>,
): Promise<MappedVote> {
  const success = await readXmlFixture(clerkRollCallUrl(2026, roll), clerkRollCallSchema);
  return mapClerkRollCall(
    { value: success.value['rollcall-vote'], meta: success.meta },
    {
      sessionId,
      legislatorIds,
      stateCode: 'IN',
      congress: 119,
      congressSession: 2,
      rollCallNumber: roll,
      sourceUrl: clerkRollCallUrl(2026, roll).href,
    },
  );
}

describe('loadVote', () => {
  it('loads a roll call with Indiana positions and a placeholder partial bill', async () => {
    const { sessionId, legislatorIds } = await setUp();
    const loaded = await loadVote(database.db, await houseVote(100, sessionId, legislatorIds));
    expect(loaded).toEqual({ outcome: 'inserted', createdBill: true, removed: 0, restored: 0 });
    const [bill] = await database.db.select().from(bills);
    expect(bill).toMatchObject({
      sourceId: '119-hr-5103',
      title: 'H.R. 5103',
      detailFetchedAt: null,
      identifier: 'H.R. 5103',
    });
    const [vote] = await database.db.select().from(votes);
    expect(vote).toMatchObject({
      sourceId: '119-2-100',
      billId: bill?.id,
      yesCount: 207,
      noCount: 214,
      notVotingCount: 11,
      passed: false,
    });
    const positions = await database.db.select().from(votePositions);
    expect(positions).toHaveLength(9);
    expect(positions.every((position) => position.legislatorId !== null)).toBe(true);
  });

  it('is a no-op on a re-run and links an existing bill without overwriting it', async () => {
    const { sessionId, legislatorIds } = await setUp();
    await loadVote(database.db, await houseVote(100, sessionId, legislatorIds));
    await database.db.update(bills).set({
      title: 'Make the District of Columbia Safe and Beautiful Act',
      detailFetchedAt: new Date(),
    });
    const before = [
      await snapshotTable(database.db, bills),
      await snapshotTable(database.db, votes),
      await snapshotTable(database.db, votePositions),
    ];
    const again = await loadVote(database.db, await houseVote(100, sessionId, legislatorIds));
    expect(again).toEqual({ outcome: 'unchanged', createdBill: false, removed: 0, restored: 0 });
    expect([
      await snapshotTable(database.db, bills),
      await snapshotTable(database.db, votes),
      await snapshotTable(database.db, votePositions),
    ]).toEqual(before);
  });

  it('upgrades a Clerk-loaded row in place when house-vote data arrives, keeping ids', async () => {
    const { sessionId, legislatorIds } = await setUp();
    await loadVote(database.db, await clerkVote(100, sessionId, legislatorIds));
    const [fromClerk] = await database.db.select().from(votes);
    const clerkPositions = await database.db
      .select({ id: votePositions.id, voterKey: votePositions.voterKey })
      .from(votePositions);
    expect(fromClerk).toMatchObject({
      sourceUpdatedAt: null,
      description: 'Make the District of Columbia Safe and Beautiful Act',
    });
    const upgraded = await loadVote(database.db, await houseVote(100, sessionId, legislatorIds));
    expect(upgraded.outcome).toBe('updated');
    const [fromHouse] = await database.db.select().from(votes);
    expect(fromHouse).toMatchObject({
      id: fromClerk?.id,
      sourceUpdatedAt: new Date('2026-03-26T15:08:21-04:00'),
    });
    // house-vote JSON has no description, so it never clears the Clerk's.
    expect(fromHouse?.description).toBe('Make the District of Columbia Safe and Beautiful Act');
    const housePositions = await database.db
      .select({ id: votePositions.id, voterKey: votePositions.voterKey })
      .from(votePositions);
    expect(
      housePositions.toSorted((left, right) => (left.voterKey < right.voterKey ? -1 : 1)),
    ).toEqual(clerkPositions.toSorted((left, right) => (left.voterKey < right.voterKey ? -1 : 1)));
  });

  it('marks positions that vanish removed instead of deleting them', async () => {
    const { sessionId, legislatorIds } = await setUp();
    const vote = await houseVote(300, sessionId, legislatorIds);
    await loadVote(database.db, vote);
    const fewer = await loadVote(database.db, { ...vote, positions: vote.positions.slice(1) });
    expect(fewer).toMatchObject({ outcome: 'updated', removed: 1 });
    expect(await database.db.select().from(votePositions)).toHaveLength(9);
    expect(
      await database.db.select().from(votePositions).where(isNotNull(votePositions.removedAt)),
    ).toHaveLength(1);
    expect(await loadVote(database.db, vote)).toMatchObject({ outcome: 'updated', restored: 1 });
  });

  it('reads stored votes and the highest roll number per session', async () => {
    const { sessionId, legislatorIds } = await setUp();
    await loadVote(database.db, await houseVote(100, sessionId, legislatorIds));
    await loadVote(database.db, await houseVote(300, sessionId, legislatorIds));
    const reader = createFederalReader(database.db);
    expect([...(await reader.storedHouseVotes(sessionId, 2)).keys()].toSorted()).toEqual([
      '119-2-100',
      '119-2-300',
    ]);
    expect(await reader.maxStoredRollCall(sessionId, 2)).toBe(300);
    expect(await reader.maxStoredRollCall(sessionId, 1)).toBeNull();
  });
});

describe('ensurePartialBill (shared with M1-05)', () => {
  it('inserts a partial bill with the given title once, and never updates it', async () => {
    const { sessionId } = await setUp();
    const input = {
      key: { congress: 119, type: 's', number: 2403 } as const,
      sessionId,
      title: 'Retire through Ownership Act',
      officialTitle: null,
    };
    const first = await ensurePartialBill(database.db, input);
    expect(first.created).toBe(true);
    const second = await ensurePartialBill(database.db, { ...input, title: 'Other title' });
    expect(second).toEqual({ billId: first.billId, created: false });
    const [row] = await database.db.select().from(bills).where(eq(bills.id, first.billId));
    expect(row).toMatchObject({
      title: 'Retire through Ownership Act',
      chamber: 'senate',
      slug: 's-2403-119',
      detailFetchedAt: null,
    });
  });
});
