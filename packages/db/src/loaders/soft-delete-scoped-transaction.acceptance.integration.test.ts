/**
 * M1-10 acceptance (independent of the implementer's tests): the "scoped set replacement outside
 * replaceChildSet" recipe (docs/design/M1-10-soft-deletes.md §4.5) — `markRowsRemoved` and an upsert
 * composed by the caller inside one transaction, the shape M1-06 (votes per bill) and M1-04 (terms
 * per member) will use. Attack-list items: "mark-then-upsert composed inside one caller transaction"
 * and "rollback leaves neither marks nor restores" for that composed shape specifically — distinct
 * from `replaceChildSet`'s own internal transaction, which has its own acceptance file.
 */
import { and, eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import type { DatabaseExecutor } from '../client.js';
import { legislativeSessions } from '../schema/legislation.js';
import { type VoteInsert, votes } from '../schema/votes.js';
import { withDeletesForbidden } from '../testing/forbid-deletes.js';
import { singleRow } from '../testing/rows.js';
import { useTestDatabase } from '../testing/use-test-database.js';
import { withTransaction } from '../with-transaction.js';
import { markRowsRemoved } from './mark-rows-removed.js';
import { upsertBySourceKey } from './upsert-by-source-key.js';

describe('the M1-06 recipe composed by the caller: mark, then upsert, in one transaction (design §4.5)', () => {
  const testDatabase = useTestDatabase();

  async function createSession(): Promise<string> {
    return singleRow(
      await testDatabase.db
        .insert(legislativeSessions)
        .values({ level: 'state', identifier: '2026', name: '2026 Regular Session' })
        .returning({ id: legislativeSessions.id }),
      'session',
    ).id;
  }

  function vote(sessionId: string, sourceId: string): VoteInsert {
    return {
      level: 'state',
      chamber: 'house',
      source: 'openstates',
      sourceId,
      sessionId,
      votedOn: '2026-05-01',
      question: '3rd Reading',
      result: 'Passed',
    };
  }

  /**
   * The recipe itself (design §4.5, step 1 then step 2): mark the bill's stale votes, then upsert
   * the incoming ones, both against `executor` so a caller-supplied transaction covers both steps.
   */
  async function replaceBillVotes(
    executor: DatabaseExecutor,
    sessionId: string,
    incomingSourceIds: ReadonlyArray<string>,
  ) {
    const { removedKeys } = await markRowsRemoved(executor, {
      table: votes,
      scope: [
        { column: votes.source, value: 'openstates' },
        { column: votes.sessionId, value: sessionId },
      ],
      keyColumn: votes.sourceId,
      keepKeys: incomingSourceIds,
    });
    const upserted = await upsertBySourceKey(
      executor,
      votes,
      incomingSourceIds.map((sourceId) => vote(sessionId, sourceId)),
      { managedColumns: ['question', 'result'] },
    );
    return { removedKeys, upserted };
  }

  it('composes cleanly inside one caller transaction: marks and restores land together', async () => {
    const sessionId = await createSession();
    await upsertBySourceKey(
      testDatabase.db,
      votes,
      ['V1', 'V2', 'V3'].map((sourceId) => vote(sessionId, sourceId)),
      { managedColumns: ['question', 'result'] },
    );
    // V2 vanished from the source; V3 stays. Both steps run inside one transaction the caller opens.
    const { removedKeys, upserted } = await withTransaction(testDatabase.db, (transaction) =>
      replaceBillVotes(transaction, sessionId, ['V1', 'V3']),
    );

    expect(removedKeys).toEqual(['V2']);
    expect(upserted.map((row) => `${row.sourceId}:${row.outcome}`)).toEqual([
      'V1:unchanged',
      'V3:unchanged',
    ]);
    const stored = await testDatabase.db
      .select({ sourceId: votes.sourceId, removedAt: votes.removedAt })
      .from(votes)
      .where(eq(votes.source, 'openstates'));
    const byKey = new Map(stored.map((row) => [row.sourceId, row.removedAt]));
    expect(byKey.get('V2')).toBeInstanceOf(Date);
    expect(byKey.get('V1')).toBeNull();
    expect(byKey.get('V3')).toBeNull();
  });

  it('a vote that vanished and came back within the same composed transaction is restored', async () => {
    const sessionId = await createSession();
    await upsertBySourceKey(testDatabase.db, votes, [vote(sessionId, 'V10')], {
      managedColumns: ['question', 'result'],
    });
    // First: V10 vanishes (an empty incoming set for this scope).
    await withTransaction(testDatabase.db, (transaction) =>
      replaceBillVotes(transaction, sessionId, []),
    );
    const removedRow = singleRow(
      await testDatabase.db.select().from(votes).where(eq(votes.sourceId, 'V10')),
      'V10 removed',
    );
    expect(removedRow.removedAt).not.toBeNull();

    // Then: V10 reappears in the very next run, marked and restored in the same transaction.
    const { removedKeys, upserted } = await withTransaction(testDatabase.db, (transaction) =>
      replaceBillVotes(transaction, sessionId, ['V10']),
    );

    expect(removedKeys).toEqual([]); // nothing new vanished this time
    expect(upserted).toEqual([
      { id: removedRow.id, source: 'openstates', sourceId: 'V10', outcome: 'restored' },
    ]);
  });

  describe('rollback (attack list: "rollback leaves neither marks nor restores")', () => {
    it('a caller rollback undoes both the mark and the restore made by the composed recipe', async () => {
      const sessionId = await createSession();
      await upsertBySourceKey(
        testDatabase.db,
        votes,
        ['V20', 'V21'].map((sourceId) => vote(sessionId, sourceId)),
        { managedColumns: ['question', 'result'] },
      );
      // V21 is removed ahead of time, outside the transaction under test.
      await markRowsRemoved(testDatabase.db, {
        table: votes,
        scope: [
          { column: votes.source, value: 'openstates' },
          { column: votes.sessionId, value: sessionId },
        ],
        keyColumn: votes.sourceId,
        keepKeys: ['V20'],
      });
      const beforeRollback = await testDatabase.db
        .select()
        .from(votes)
        .where(and(eq(votes.sessionId, sessionId)));

      await withTransaction(testDatabase.db, async (transaction) => {
        // Restores V21 and removes V20, all inside a transaction the caller then rolls back.
        await replaceBillVotes(transaction, sessionId, ['V21']);
        transaction.rollback();
      }).catch(() => undefined);

      const afterRollback = await testDatabase.db
        .select()
        .from(votes)
        .where(and(eq(votes.sessionId, sessionId)));
      expect(afterRollback).toEqual(beforeRollback); // neither the new mark nor the restore stuck
      const byKey = new Map(afterRollback.map((row) => [row.sourceId, row.removedAt]));
      expect(byKey.get('V20')).toBeNull(); // never actually marked
      expect(byKey.get('V21')).not.toBeNull(); // never actually restored
    });

    it('a thrown error inside the composed recipe rolls back the mark half even though it ran first', async () => {
      const sessionId = await createSession();
      await upsertBySourceKey(testDatabase.db, votes, [vote(sessionId, 'V30')], {
        managedColumns: ['question', 'result'],
      });

      await expect(
        withTransaction(testDatabase.db, async (transaction) => {
          // The mark step runs and would remove V30; the upsert step then fails, which must roll
          // the mark back too, since the two steps share one transaction (design §4.5).
          await markRowsRemoved(transaction, {
            table: votes,
            scope: [
              { column: votes.source, value: 'openstates' },
              { column: votes.sessionId, value: sessionId },
            ],
            keyColumn: votes.sourceId,
            keepKeys: [],
          });
          throw new Error('the upsert half failed');
        }),
      ).rejects.toThrow('the upsert half failed');

      const stillLive = singleRow(
        await testDatabase.db.select().from(votes).where(eq(votes.sourceId, 'V30')),
        'V30',
      );
      expect(stillLive.removedAt).toBeNull();
    });
  });

  it('issues no DELETE across the composed recipe, mark and restore both', async () => {
    const sessionId = await createSession();
    await withDeletesForbidden(testDatabase.pool, ['votes'], async () => {
      await upsertBySourceKey(testDatabase.db, votes, [vote(sessionId, 'V40')], {
        managedColumns: ['question', 'result'],
      });
      await withTransaction(testDatabase.db, (transaction) =>
        replaceBillVotes(transaction, sessionId, []),
      );
      await withTransaction(testDatabase.db, (transaction) =>
        replaceBillVotes(transaction, sessionId, ['V40']),
      );
    });
    expect(await testDatabase.db.$count(votes)).toBe(1);
  });
});
