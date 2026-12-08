/**
 * M1-10 acceptance (independent of the implementer's tests): `notRemoved(table)` against real rows,
 * in particular the "removable ancestor" rule (docs/design/M1-10-soft-deletes.md §4.6 item 1): "Every
 * query over a removable table applies `notRemoved(table)` to it and to every removable table on its
 * join path. A row whose removable parent is removed is hidden too, whatever its own `removed_at`" —
 * worked through with the exact shape design §4.7 gives for M1-07's position query.
 */
import { and, eq } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { describe, expect, it } from 'vitest';
import { markRowsRemoved } from './loaders/mark-rows-removed.js';
import { notRemoved } from './removable-table.js';
import { legislativeSessions } from './schema/legislation.js';
import { votePositions, votes } from './schema/votes.js';
import { singleRow } from './testing/rows.js';
import { useTestDatabase } from './testing/use-test-database.js';

describe('notRemoved against real rows (design §4.6 item 1, §4.7 "shape of M1-07\'s position query")', () => {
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

  async function createVote(sessionId: string, sourceId: string): Promise<string> {
    return singleRow(
      await testDatabase.db
        .insert(votes)
        .values({
          level: 'federal',
          chamber: 'house',
          source: 'house_clerk',
          sourceId,
          sessionId,
          votedOn: '2026-01-20',
          question: 'On Passage',
          result: 'Passed',
        })
        .returning({ id: votes.id }),
      'vote',
    ).id;
  }

  async function positionsVisibleThrough(voteId: string): Promise<ReadonlyArray<string>> {
    // The exact shape design §4.7 gives for listRecentVotePositions: notRemoved(votePositions) in
    // the WHERE clause, notRemoved(votes) in the JOIN condition (the ancestor rule).
    const rows = await testDatabase.db
      .select({ voterKey: votePositions.voterKey })
      .from(votePositions)
      .innerJoin(votes, and(eq(votes.id, votePositions.voteId), notRemoved(votes)))
      .where(and(eq(votePositions.voteId, voteId), notRemoved(votePositions)));
    return rows.map((row) => row.voterKey);
  }

  it('notRemoved(votePositions) alone hides a removed position on an otherwise-live vote', async () => {
    const sessionId = await createSession();
    const voteId = await createVote(sessionId, 'V1');
    await testDatabase.db.insert(votePositions).values([
      { voteId, voterKey: 'P1', voterName: 'Live Position', option: 'yes', rawOption: 'Yea' },
      { voteId, voterKey: 'P2', voterName: 'Removed Position', option: 'no', rawOption: 'Nay' },
    ]);
    await markRowsRemoved(testDatabase.db, {
      table: votePositions,
      scope: [{ column: votePositions.voteId, value: voteId }],
      keyColumn: votePositions.voterKey,
      keepKeys: ['P1'],
    });

    expect(await positionsVisibleThrough(voteId)).toEqual(['P1']);
  });

  it('a LIVE position under a REMOVED vote is hidden too: the removable-ancestor rule (design §4.6 item 1)', async () => {
    const sessionId = await createSession();
    const voteId = await createVote(sessionId, 'V2');
    await testDatabase.db
      .insert(votePositions)
      .values({ voteId, voterKey: 'P3', voterName: 'Still Live', option: 'yes', rawOption: 'Yea' });

    // The position itself is never touched; only its parent vote is removed.
    await markRowsRemoved(testDatabase.db, {
      table: votes,
      scope: [
        { column: votes.source, value: 'house_clerk' },
        { column: votes.sessionId, value: sessionId },
      ],
      keyColumn: votes.sourceId,
      keepKeys: [],
    });
    const position = singleRow(
      await testDatabase.db.select().from(votePositions).where(eq(votePositions.voteId, voteId)),
      'position',
    );
    expect(position.removedAt).toBeNull(); // confirms the mark truly never cascaded to the child

    expect(await positionsVisibleThrough(voteId)).toEqual([]); // hidden anyway, through the join
  });

  it('the position comes back once its parent vote is restored, having never been touched itself', async () => {
    const sessionId = await createSession();
    const voteId = await createVote(sessionId, 'V3');
    await testDatabase.db
      .insert(votePositions)
      .values({ voteId, voterKey: 'P4', voterName: 'Untouched', option: 'yes', rawOption: 'Yea' });
    await markRowsRemoved(testDatabase.db, {
      table: votes,
      scope: [
        { column: votes.source, value: 'house_clerk' },
        { column: votes.sessionId, value: sessionId },
      ],
      keyColumn: votes.sourceId,
      keepKeys: [],
    });
    expect(await positionsVisibleThrough(voteId)).toEqual([]);

    await testDatabase.db.update(votes).set({ removedAt: null }).where(eq(votes.id, voteId));

    expect(await positionsVisibleThrough(voteId)).toEqual(['P4']);
  });

  it('works through alias(): notRemoved renders against the alias, not the base table', async () => {
    const sessionId = await createSession();
    const voteId = await createVote(sessionId, 'V4');
    const aliasedVotes = alias(votes, 'v');
    await markRowsRemoved(testDatabase.db, {
      table: votes,
      scope: [
        { column: votes.source, value: 'house_clerk' },
        { column: votes.sessionId, value: sessionId },
      ],
      keyColumn: votes.sourceId,
      keepKeys: [],
    });

    const rows = await testDatabase.db
      .select({ id: aliasedVotes.id })
      .from(aliasedVotes)
      .where(notRemoved(aliasedVotes));

    expect(rows.find((row) => row.id === voteId)).toBeUndefined();
  });
});
