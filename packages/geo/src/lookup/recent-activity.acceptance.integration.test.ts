/**
 * Acceptance tests (Postgres) for soft-delete reads in recent activity, derived from the M1-10
 * addendum on the M1-07 design ("Every read over a removable table applies notRemoved(table),
 * including joins through a removable parent (a position under a removed vote is hidden). This
 * applies to the lookup CLI's recent-activity queries") and the card's attack list item 3
 * ("Soft-delete reads: recent activity excludes a sponsorship marked removed, a vote position
 * marked removed, and a position whose parent vote is removed; restoration brings them back").
 * Independent of the implementer's own recent-activity.integration.test.ts.
 */
import { type DatabaseExecutor, seedAll, upsertByNaturalKey, votes } from '@just-us/db';
import { useTestDatabase } from '@just-us/db/testing';
import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import {
  findSessionId,
  insertTestBill,
  insertTestLegislator,
  insertTestVote,
  removeTestVote,
  replaceTestSponsorships,
  replaceTestVotePositions,
} from '../testing/lookup-test-data.js';
import { listRecentSponsorships, listRecentVotePositions } from './recent-activity.js';

const FEDERAL_SESSION_IDENTIFIER = '119';

/** Restores a removed vote (design: restoration is the upsert loaders' job, never a direct write
 * to removed_at). Natural key: (source, sourceId); re-inserts everything the stored row carries. */
async function restoreTestVote(db: DatabaseExecutor, sourceId: string): Promise<void> {
  const [stored] = await db.select().from(votes).where(eq(votes.sourceId, sourceId));
  if (stored === undefined) {
    throw new Error(`No vote with sourceId ${sourceId} to restore`);
  }
  const {
    id: _id,
    createdAt: _createdAt,
    updatedAt: _updatedAt,
    removedAt: _removedAt,
    ...row
  } = stored;
  await upsertByNaturalKey(db, votes, [row], {
    conflictTarget: [votes.source, votes.sourceId],
    managedColumns: [],
  });
}

describe('recent activity soft-delete reads (Postgres)', () => {
  const testDatabase = useTestDatabase();

  async function seed(): Promise<{ readonly legislatorId: string; readonly sessionId: string }> {
    await seedAll(testDatabase.db);
    const legislatorId = await insertTestLegislator(testDatabase.db, {
      slug: 'test-recent-activity',
      displayName: 'Test Recent Activity',
      level: 'federal',
    });
    const sessionId = await findSessionId(testDatabase.db, 'federal', FEDERAL_SESSION_IDENTIFIER);
    return { legislatorId, sessionId };
  }

  describe('sponsorships', () => {
    it('a sponsorship marked removed (replaceChildSet dropping it from the set) is excluded, and restoring it brings it back', async () => {
      const { legislatorId, sessionId } = await seed();
      const billId = await insertTestBill(testDatabase.db, {
        sessionId,
        level: 'federal',
        chamber: 'house',
        billType: 'hr',
        number: 1,
        identifier: 'H.R. 1',
        slug: 'hr-1-119',
        title: 'Bill One',
        introducedOn: '2026-01-05',
      });
      const full = [
        {
          sourceKey: 'keep',
          legislatorId,
          sponsorName: 'Test Recent Activity',
          role: 'sponsor',
          isPrimary: true,
          sponsoredOn: '2026-01-05',
        },
        {
          sourceKey: 'drop-me',
          legislatorId,
          sponsorName: 'Test Recent Activity',
          role: 'cosponsor',
          isPrimary: false,
          sponsoredOn: '2026-01-06',
        },
      ] as const;

      await replaceTestSponsorships(testDatabase.db, billId, full);
      const before = await listRecentSponsorships(testDatabase.db, legislatorId, 10);
      expect(before.map((s) => s.activityOn)).toEqual(['2026-01-06', '2026-01-05']);

      // A later replacement omitting 'drop-me' marks it removed (replaceChildSet, not a direct write).
      await replaceTestSponsorships(testDatabase.db, billId, [full[0]]);
      const afterRemoval = await listRecentSponsorships(testDatabase.db, legislatorId, 10);
      expect(afterRemoval).toHaveLength(1);
      expect(afterRemoval[0]?.activityOn).toBe('2026-01-05');

      // Reappearing in a later set restores it (replaceChildSet's own "restored" outcome).
      await replaceTestSponsorships(testDatabase.db, billId, full);
      const afterRestoration = await listRecentSponsorships(testDatabase.db, legislatorId, 10);
      expect(afterRestoration.map((s) => s.activityOn)).toEqual(['2026-01-06', '2026-01-05']);
    });

    it('a withdrawn sponsorship is excluded independently of removal', async () => {
      const { legislatorId, sessionId } = await seed();
      const billId = await insertTestBill(testDatabase.db, {
        sessionId,
        level: 'federal',
        chamber: 'house',
        billType: 'hr',
        number: 2,
        identifier: 'H.R. 2',
        slug: 'hr-2-119',
        title: 'Bill Two',
      });
      await replaceTestSponsorships(testDatabase.db, billId, [
        {
          sourceKey: 'withdrawn',
          legislatorId,
          sponsorName: 'Test Recent Activity',
          role: 'cosponsor',
          isPrimary: false,
          sponsoredOn: '2026-02-01',
          withdrawnOn: '2026-02-10',
        },
      ]);
      expect(await listRecentSponsorships(testDatabase.db, legislatorId, 10)).toEqual([]);
    });

    it("limit truncates to the newest N, and another legislator's sponsorships never appear", async () => {
      const { legislatorId, sessionId } = await seed();
      const otherLegislatorId = await insertTestLegislator(testDatabase.db, {
        slug: 'test-other',
        displayName: 'Other',
        level: 'federal',
      });
      const billId = await insertTestBill(testDatabase.db, {
        sessionId,
        level: 'federal',
        chamber: 'house',
        billType: 'hr',
        number: 3,
        identifier: 'H.R. 3',
        slug: 'hr-3-119',
        title: 'Bill Three',
      });
      await replaceTestSponsorships(testDatabase.db, billId, [
        {
          sourceKey: 'a',
          legislatorId,
          sponsorName: 'x',
          role: 'cosponsor',
          isPrimary: false,
          sponsoredOn: '2026-01-01',
        },
        {
          sourceKey: 'b',
          legislatorId,
          sponsorName: 'x',
          role: 'cosponsor',
          isPrimary: false,
          sponsoredOn: '2026-01-02',
        },
        {
          sourceKey: 'c',
          legislatorId,
          sponsorName: 'x',
          role: 'cosponsor',
          isPrimary: false,
          sponsoredOn: '2026-01-03',
        },
        {
          sourceKey: 'other',
          legislatorId: otherLegislatorId,
          sponsorName: 'y',
          role: 'sponsor',
          isPrimary: true,
          sponsoredOn: '2026-01-04',
        },
      ]);
      const limited = await listRecentSponsorships(testDatabase.db, legislatorId, 2);
      expect(limited.map((s) => s.activityOn)).toEqual(['2026-01-03', '2026-01-02']);
    });
  });

  describe('vote positions', () => {
    it('a vote position marked removed is excluded, and restoring it brings it back', async () => {
      const { legislatorId, sessionId } = await seed();
      const voteId = await insertTestVote(testDatabase.db, {
        sessionId,
        level: 'federal',
        chamber: 'house',
        sourceId: '119-1-001',
        votedOn: '2026-03-01',
        question: 'On Passage',
        result: 'Passed',
      });
      const full = [
        { voterKey: 'keep', voterName: 'x', legislatorId, option: 'yes' },
        { voterKey: 'drop-me', voterName: 'x', legislatorId, option: 'no' },
      ] as const;

      await replaceTestVotePositions(testDatabase.db, voteId, full);
      expect(await listRecentVotePositions(testDatabase.db, legislatorId, 10)).toHaveLength(2);

      await replaceTestVotePositions(testDatabase.db, voteId, [full[0]]);
      const afterRemoval = await listRecentVotePositions(testDatabase.db, legislatorId, 10);
      expect(afterRemoval).toHaveLength(1);
      expect(afterRemoval[0]?.option).toBe('yes');

      await replaceTestVotePositions(testDatabase.db, voteId, full);
      expect(await listRecentVotePositions(testDatabase.db, legislatorId, 10)).toHaveLength(2);
    });

    it('a position whose parent vote is removed is hidden, and restoring the vote un-hides it', async () => {
      const { legislatorId, sessionId } = await seed();
      const voteId = await insertTestVote(testDatabase.db, {
        sessionId,
        level: 'federal',
        chamber: 'house',
        sourceId: '119-1-002',
        votedOn: '2026-03-05',
        question: 'On Passage',
        result: 'Passed',
      });
      await replaceTestVotePositions(testDatabase.db, voteId, [
        { voterKey: 'voter', voterName: 'x', legislatorId, option: 'no' },
      ]);
      expect(await listRecentVotePositions(testDatabase.db, legislatorId, 10)).toHaveLength(1);

      await removeTestVote(testDatabase.db, voteId);
      expect(await listRecentVotePositions(testDatabase.db, legislatorId, 10)).toEqual([]);

      await restoreTestVote(testDatabase.db, '119-1-002');
      expect(await listRecentVotePositions(testDatabase.db, legislatorId, 10)).toHaveLength(1);
    });

    it("a position with no resolved legislator (legislator_id null) never matches any legislator's query", async () => {
      const { legislatorId, sessionId } = await seed();
      const voteId = await insertTestVote(testDatabase.db, {
        sessionId,
        level: 'federal',
        chamber: 'house',
        sourceId: '119-1-003',
        votedOn: '2026-03-10',
        question: 'On Passage',
        result: 'Passed',
      });
      await replaceTestVotePositions(testDatabase.db, voteId, [
        { voterKey: 'resolved', voterName: 'x', legislatorId, option: 'yes' },
        { voterKey: 'unresolved', voterName: 'Unknown Member', legislatorId: null, option: 'yes' },
      ]);
      const positions = await listRecentVotePositions(testDatabase.db, legislatorId, 10);
      expect(positions).toHaveLength(1);
    });

    it('a nomination-style vote with no bill reports billIdentifier: null, not a join failure', async () => {
      const { legislatorId, sessionId } = await seed();
      const voteId = await insertTestVote(testDatabase.db, {
        sessionId,
        level: 'federal',
        chamber: 'senate',
        sourceId: '119-1-004',
        votedOn: '2026-03-15',
        question: 'On the Nomination',
        result: 'Confirmed',
        billId: null,
      });
      await replaceTestVotePositions(testDatabase.db, voteId, [
        { voterKey: 'voter', voterName: 'x', legislatorId, option: 'yes' },
      ]);
      const [position] = await listRecentVotePositions(testDatabase.db, legislatorId, 10);
      expect(position?.billIdentifier).toBeNull();
      expect(position?.billTitle).toBeNull();
    });
  });
});
