/**
 * The read rule of design rule 6 (M1-10 design §4.6) against Postgres: `notRemoved(table)` hides
 * removed rows, applied to the table itself and to every removable table on the join path. Rows
 * are marked removed with direct updates here, so these tests exercise only the read helper.
 */
import { and, eq, inArray } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { describe, expect, it } from 'vitest';
import { notRemoved } from './removable-table.js';
import { bills, legislativeSessions, sponsorships } from './schema/legislation.js';
import { legislators } from './schema/people.js';
import { votePositions, votes } from './schema/votes.js';
import { singleRow } from './testing/rows.js';
import { useTestDatabase } from './testing/use-test-database.js';

/** When the fixture's removed rows vanished; any instant works, the readers only test for null. */
const REMOVED_AT = new Date('2026-09-20T12:00:00.000Z');

describe('notRemoved (read side of design rule 6)', () => {
  const testDatabase = useTestDatabase();

  async function createSession(): Promise<string> {
    return singleRow(
      await testDatabase.db
        .insert(legislativeSessions)
        .values({ level: 'federal', identifier: '119', name: '119th Congress' })
        .returning({ id: legislativeSessions.id }),
      'session',
    ).id;
  }

  async function createBill(sessionId: string): Promise<string> {
    return singleRow(
      await testDatabase.db
        .insert(bills)
        .values({
          level: 'federal',
          source: 'congress_gov',
          sourceId: '119-hr-1',
          sessionId,
          chamber: 'house',
          billType: 'hr',
          number: 1,
          identifier: 'H.R. 1',
          slug: 'hr-1-119',
          title: 'Bill 1',
        })
        .returning({ id: bills.id }),
      'bill',
    ).id;
  }

  async function createLegislator(): Promise<string> {
    return singleRow(
      await testDatabase.db
        .insert(legislators)
        .values({
          level: 'federal',
          source: 'congress_gov',
          sourceId: 'Y000064',
          slug: 'todd-young',
          displayName: 'Todd Young',
        })
        .returning({ id: legislators.id }),
      'legislator',
    ).id;
  }

  async function createVote(sessionId: string, sourceId: string): Promise<string> {
    return singleRow(
      await testDatabase.db
        .insert(votes)
        .values({
          level: 'federal',
          chamber: 'senate',
          source: 'senate_gov',
          sourceId,
          sessionId,
          votedOn: '2026-01-20',
          question: 'On Passage',
          result: 'Passed',
        })
        .returning({ id: votes.id }),
      `vote ${sourceId}`,
    ).id;
  }

  it('a query with notRemoved(sponsorships) returns only live rows', async () => {
    const billId = await createBill(await createSession());
    await testDatabase.db.insert(sponsorships).values(
      ['S001', 'C002', 'C003'].map((sourceKey) => ({
        billId,
        sourceKey,
        sponsorName: `Sponsor ${sourceKey}`,
        role: sourceKey.startsWith('S') ? 'sponsor' : 'cosponsor',
        isPrimary: sourceKey.startsWith('S'),
      })),
    );
    await testDatabase.db
      .update(sponsorships)
      .set({ removedAt: REMOVED_AT })
      .where(eq(sponsorships.sourceKey, 'C002'));

    const everyRow = await testDatabase.db
      .select({ sourceKey: sponsorships.sourceKey })
      .from(sponsorships)
      .where(eq(sponsorships.billId, billId))
      .orderBy(sponsorships.sourceKey);
    const liveRows = await testDatabase.db
      .select({ sourceKey: sponsorships.sourceKey })
      .from(sponsorships)
      .where(and(eq(sponsorships.billId, billId), notRemoved(sponsorships)))
      .orderBy(sponsorships.sourceKey);

    expect(everyRow.map((row) => row.sourceKey)).toEqual(['C002', 'C003', 'S001']);
    expect(liveRows.map((row) => row.sourceKey)).toEqual(['C003', 'S001']);
  });

  describe("M1-07's position query: filter the positions and every removable parent", () => {
    /**
     * A live vote with a live and a removed position, and a removed vote with a live position, all
     * cast by one legislator.
     */
    async function seedPositions(): Promise<{
      readonly legislatorId: string;
      readonly liveVoteId: string;
      readonly removedVoteId: string;
    }> {
      const sessionId = await createSession();
      const legislatorId = await createLegislator();
      const liveVoteId = await createVote(sessionId, '119-2-00001');
      const removedVoteId = await createVote(sessionId, '119-2-00002');
      await testDatabase.db.insert(votePositions).values([
        {
          voteId: liveVoteId,
          legislatorId,
          voterKey: 'S391',
          voterName: 'Young',
          option: 'yes',
          rawOption: 'Yea',
        },
        {
          voteId: liveVoteId,
          legislatorId,
          voterKey: 'name:young',
          voterName: 'Young',
          option: 'yes',
          rawOption: 'Yea',
          removedAt: REMOVED_AT,
        },
        {
          voteId: removedVoteId,
          legislatorId,
          voterKey: 'S391',
          voterName: 'Young',
          option: 'no',
          rawOption: 'Nay',
        },
      ]);
      await testDatabase.db
        .update(votes)
        .set({ removedAt: REMOVED_AT })
        .where(eq(votes.id, removedVoteId));
      return { legislatorId, liveVoteId, removedVoteId };
    }

    it('without the filters every position shows, so the fixture really has removed rows', async () => {
      const { legislatorId } = await seedPositions();

      const unfiltered = await testDatabase.db
        .select({ voteId: votePositions.voteId })
        .from(votePositions)
        .innerJoin(votes, eq(votes.id, votePositions.voteId))
        .where(eq(votePositions.legislatorId, legislatorId));

      expect(unfiltered).toHaveLength(3);
    });

    it('hides a removed position on a live vote and a live position on a removed vote', async () => {
      const { legislatorId, liveVoteId } = await seedPositions();

      const listed = await testDatabase.db
        .select({
          voteId: votes.id,
          votedOn: votes.votedOn,
          voterKey: votePositions.voterKey,
          option: votePositions.option,
        })
        .from(votePositions)
        .innerJoin(votes, and(eq(votes.id, votePositions.voteId), notRemoved(votes)))
        .where(and(eq(votePositions.legislatorId, legislatorId), notRemoved(votePositions)));

      expect(listed).toEqual([
        { voteId: liveVoteId, votedOn: '2026-01-20', voterKey: 'S391', option: 'yes' },
      ]);
    });

    it('works with an aliased table', async () => {
      const { legislatorId, liveVoteId, removedVoteId } = await seedPositions();
      const vote = alias(votes, 'v');

      const liveVotes = await testDatabase.db
        .select({ id: vote.id })
        .from(vote)
        .where(and(inArray(vote.id, [liveVoteId, removedVoteId]), notRemoved(vote)));
      const listed = await testDatabase.db
        .select({ voteId: vote.id })
        .from(votePositions)
        .innerJoin(vote, and(eq(vote.id, votePositions.voteId), notRemoved(vote)))
        .where(and(eq(votePositions.legislatorId, legislatorId), notRemoved(votePositions)));

      expect(liveVotes).toEqual([{ id: liveVoteId }]);
      expect(listed).toEqual([{ voteId: liveVoteId }]);
    });
  });
});
