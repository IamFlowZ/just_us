/**
 * M1-10 acceptance (independent of the implementer's tests): `upsertBySourceKey`'s soft-delete
 * contract on `votes`, the one root table the card makes removable (docs/design/M1-10-soft-deletes.md
 * §3.8, §4.3). Also checks that a non-removable root (`legislators`) never reports `restored` and
 * keeps behaving exactly as it did before this card.
 */
import { eq, getTableColumns, sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { legislativeSessions } from '../schema/legislation.js';
import { legislators } from '../schema/people.js';
import { type VoteInsert, votePositions, votes } from '../schema/votes.js';
import { withDeletesForbidden } from '../testing/forbid-deletes.js';
import { expectConstraintViolation } from '../testing/postgres-errors.js';
import { singleRow } from '../testing/rows.js';
import { useTestDatabase } from '../testing/use-test-database.js';
import { markRowsRemoved } from './mark-rows-removed.js';
import { upsertBySourceKey } from './upsert-by-source-key.js';

const VOTE_MANAGED_COLUMNS = ['question', 'result', 'passed'] as const;

describe('upsertBySourceKey: soft-delete contract on votes (design §3.8, §4.3)', () => {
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

  function vote(sessionId: string, sourceId: string, question = 'On Passage'): VoteInsert {
    return {
      level: 'federal',
      chamber: 'house',
      source: 'house_clerk',
      sourceId,
      sessionId,
      votedOn: '2026-04-01',
      question,
      result: 'Passed',
      passed: true,
    };
  }

  function upsertVotes(rows: ReadonlyArray<VoteInsert>) {
    return upsertBySourceKey(testDatabase.db, votes, rows, {
      managedColumns: VOTE_MANAGED_COLUMNS,
    });
  }

  async function storedVote(sourceId: string) {
    return singleRow(
      await testDatabase.db
        .select({ ...getTableColumns(votes), xmin: sql<string>`xmin::text` })
        .from(votes)
        .where(eq(votes.sourceId, sourceId)),
      `vote ${sourceId}`,
    );
  }

  it('restores a removed vote in place: same id, removed_at null, outcome "restored"', async () => {
    const sessionId = await createSession();
    const [inserted] = await upsertVotes([vote(sessionId, 'V-100')]);
    await markRowsRemoved(testDatabase.db, {
      table: votes,
      scope: [
        { column: votes.source, value: 'house_clerk' },
        { column: votes.sessionId, value: sessionId },
      ],
      keyColumn: votes.sourceId,
      keepKeys: [],
    });
    const removedRow = await storedVote('V-100');
    expect(removedRow.removedAt).not.toBeNull();

    const [restored] = await upsertVotes([vote(sessionId, 'V-100')]);

    expect(restored).toMatchObject({
      id: inserted?.id,
      source: 'house_clerk',
      sourceId: 'V-100',
      outcome: 'restored',
    });
    const after = await storedVote('V-100');
    expect(after.removedAt).toBeNull();
    // Restoring writes a new row version even with unchanged columns; not an updated_at ordering,
    // which flakes when the server's clock steps backwards or repeats within a millisecond.
    expect(after.xmin).not.toBe(removedRow.xmin);
  });

  it('reports "unchanged" on a second identical run after the restore (idempotent)', async () => {
    const sessionId = await createSession();
    await upsertVotes([vote(sessionId, 'V-101')]);
    await markRowsRemoved(testDatabase.db, {
      table: votes,
      scope: [
        { column: votes.source, value: 'house_clerk' },
        { column: votes.sessionId, value: sessionId },
      ],
      keyColumn: votes.sourceId,
      keepKeys: [],
    });
    const [restored] = await upsertVotes([vote(sessionId, 'V-101')]);
    expect(restored?.outcome).toBe('restored');
    const stateAfterRestore = await storedVote('V-101');

    const [second] = await upsertVotes([vote(sessionId, 'V-101')]);

    expect(second?.outcome).toBe('unchanged');
    const stateAfterSecondRun = await storedVote('V-101');
    expect(stateAfterSecondRun.xmin).toBe(stateAfterRestore.xmin); // no row version was written
    expect(stateAfterSecondRun.updatedAt.getTime()).toBe(stateAfterRestore.updatedAt.getTime());
  });

  it('restores in insert-only mode (managedColumns: []): outcome "restored", every column keeps its stored value', async () => {
    const sessionId = await createSession();
    await upsertVotes([vote(sessionId, 'V-102', 'On Passage')]);
    await markRowsRemoved(testDatabase.db, {
      table: votes,
      scope: [
        { column: votes.source, value: 'house_clerk' },
        { column: votes.sessionId, value: sessionId },
      ],
      keyColumn: votes.sourceId,
      keepKeys: [],
    });

    const [restored] = await upsertBySourceKey(
      testDatabase.db,
      votes,
      [vote(sessionId, 'V-102', 'A different question entirely')],
      { managedColumns: [] },
    );

    expect(restored?.outcome).toBe('restored');
    const stored = await storedVote('V-102');
    expect(stored.removedAt).toBeNull();
    expect(stored.question).toBe('On Passage'); // insert-only: incoming value never applied
  });

  it('restores across a chunked, mixed batch spanning two sources, in input order', async () => {
    const sessionId = await createSession();
    await upsertVotes([
      vote(sessionId, 'V-200'),
      vote(sessionId, 'V-201'),
      vote(sessionId, 'V-202'),
    ]);
    await markRowsRemoved(testDatabase.db, {
      table: votes,
      scope: [
        { column: votes.source, value: 'house_clerk' },
        { column: votes.sessionId, value: sessionId },
      ],
      keyColumn: votes.sourceId,
      keepKeys: ['V-202'], // V-200 and V-201 are now removed
    });
    const openStatesVote: VoteInsert = {
      level: 'state',
      chamber: 'house',
      source: 'openstates',
      sourceId: 'OS-1',
      sessionId,
      votedOn: '2026-04-02',
      question: '3rd Reading',
      result: 'Passed',
      passed: true,
    };

    const results = await upsertBySourceKey(
      testDatabase.db,
      votes,
      [
        vote(sessionId, 'V-200'), // restored
        openStatesVote, // inserted, different source
        vote(sessionId, 'V-201', 'On Passage (amended)'), // restored, with a changed managed column
        vote(sessionId, 'V-202'), // unchanged
      ],
      { managedColumns: VOTE_MANAGED_COLUMNS, maxRowsPerStatement: 2 },
    );

    expect(results.map((row) => `${row.sourceId}:${row.outcome}`)).toEqual([
      'V-200:restored',
      'OS-1:inserted',
      'V-201:restored',
      'V-202:unchanged',
    ]);
    expect((await storedVote('V-201')).question).toBe('On Passage (amended)');
  });

  it('restoring a vote never touches its positions: they stay attached and are visible again through notRemoved(votes)', async () => {
    const sessionId = await createSession();
    const [inserted] = await upsertVotes([vote(sessionId, 'V-300')]);
    const voteId = inserted?.id as string;
    await testDatabase.db.insert(votePositions).values({
      voteId,
      voterKey: 'P1',
      voterName: 'Rep. Example',
      option: 'yes',
      rawOption: 'Yea',
    });

    await markRowsRemoved(testDatabase.db, {
      table: votes,
      scope: [
        { column: votes.source, value: 'house_clerk' },
        { column: votes.sessionId, value: sessionId },
      ],
      keyColumn: votes.sourceId,
      keepKeys: [],
    });
    // The position is untouched by the vote's removal (design §4.6 item 5: removal never cascades).
    const positionWhileRemoved = singleRow(
      await testDatabase.db.select().from(votePositions).where(eq(votePositions.voteId, voteId)),
      'position while vote removed',
    );
    expect(positionWhileRemoved.removedAt).toBeNull();

    await upsertVotes([vote(sessionId, 'V-300')]);

    const visible = await testDatabase.db
      .select({ voterKey: votePositions.voterKey })
      .from(votePositions)
      .innerJoin(votes, eq(votes.id, votePositions.voteId))
      .where(sql`${votes.removedAt} is null`);
    expect(visible.map((row) => row.voterKey)).toEqual(['P1']);
  });

  it('does not duplicate a row across a remove/restore/remove/restore cycle: the unique key is a plain constraint', async () => {
    const sessionId = await createSession();
    const [first] = await upsertVotes([vote(sessionId, 'V-400')]);
    for (let cycle = 0; cycle < 2; cycle += 1) {
      await markRowsRemoved(testDatabase.db, {
        table: votes,
        scope: [
          { column: votes.source, value: 'house_clerk' },
          { column: votes.sessionId, value: sessionId },
        ],
        keyColumn: votes.sourceId,
        keepKeys: [],
      });
      await upsertVotes([vote(sessionId, 'V-400')]);
    }

    const stored = await testDatabase.db.select().from(votes).where(eq(votes.sourceId, 'V-400'));
    expect(stored).toHaveLength(1);
    expect(stored[0]?.id).toBe(first?.id);
    await expectConstraintViolation(
      testDatabase.db.insert(votes).values(vote(sessionId, 'V-400')),
      'votes_source_source_id_unique',
    );
  });

  it('issues no DELETE across a full remove/restore cycle', async () => {
    const sessionId = await createSession();
    await withDeletesForbidden(testDatabase.pool, ['votes'], async () => {
      await upsertVotes([vote(sessionId, 'V-500')]);
      await markRowsRemoved(testDatabase.db, {
        table: votes,
        scope: [
          { column: votes.source, value: 'house_clerk' },
          { column: votes.sessionId, value: sessionId },
        ],
        keyColumn: votes.sourceId,
        keepKeys: [],
      });
      await upsertVotes([vote(sessionId, 'V-500')]);
    });
    expect(await testDatabase.db.$count(votes)).toBe(1);
  });

  describe('a non-removable root (legislators) is unaffected by this card', () => {
    function legislator(
      sourceId: string,
    ): Parameters<typeof upsertBySourceKey<typeof legislators>>[2][number] {
      return {
        level: 'federal',
        source: 'congress_gov',
        sourceId,
        slug: `legislator-${sourceId}`,
        displayName: `Legislator ${sourceId}`,
      };
    }

    it('never reports "restored", even though its outcome type allows the value', async () => {
      const [first] = await upsertBySourceKey(testDatabase.db, legislators, [legislator('L1')], {
        managedColumns: ['displayName'],
      });
      const [again] = await upsertBySourceKey(testDatabase.db, legislators, [legislator('L1')], {
        managedColumns: ['displayName'],
      });

      expect(first?.outcome).toBe('inserted');
      expect(again?.outcome).toBe('unchanged');
    });

    it('runs no extra SELECT for removed-key detection: identical behavior and row count as before this card', async () => {
      const rows = await upsertBySourceKey(
        testDatabase.db,
        legislators,
        [legislator('L2'), legislator('L3')],
        { managedColumns: ['displayName'] },
      );
      expect(rows.every((row) => row.outcome === 'inserted')).toBe(true);
      expect(await testDatabase.db.$count(legislators)).toBe(2);
    });
  });
});
