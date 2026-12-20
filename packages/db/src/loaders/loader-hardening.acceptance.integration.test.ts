/**
 * M1-09 loader acceptance (tester), two real connections where locks matter:
 *
 * - A1 / A9: an insert-only upsert on a conflicting row does not block a concurrent insert of a child
 *   of that row (a foreign-key check takes FOR KEY SHARE on the parent); managing `slug` does.
 * - A7a / A7d: `markRowsRemoved` rejects bad `keepKeys` and a scope without a foreign-key column,
 *   with the design's error code, before any statement and without touching a row.
 * - M1-06 item: a scoped replace leaves another parent's children untouched.
 */
import { and, eq, isNull } from 'drizzle-orm';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { InvalidLoaderArgumentError } from '../errors.js';
import { billActions, bills, legislativeSessions } from '../schema/legislation.js';
import { votes } from '../schema/votes.js';
import { findPostgresError } from '../testing/postgres-errors.js';
import { singleRow } from '../testing/rows.js';
import { resolveTestDatabaseConnectionString } from '../testing/test-database.js';
import { untouchableExecutor } from '../testing/untouchable-executor.js';
import { useTestDatabase } from '../testing/use-test-database.js';
import { withTransaction } from '../with-transaction.js';
import { markRowsRemoved } from './mark-rows-removed.js';
import { replaceChildSet } from './replace-child-set.js';
import { upsertByNaturalKey } from './upsert-by-natural-key.js';
import { upsertBySourceKey } from './upsert-by-source-key.js';

const LOCK_NOT_AVAILABLE = '55P03';
const CHILD_INSERT_WAIT_MILLIS = 1_500;
/** A child insert that is not blocked finishes far inside this. */
const UNBLOCKED_UPPER_BOUND_MILLIS = 1_000;

describe('M1-09 loader acceptance', () => {
  const testDatabase = useTestDatabase();
  let second: pg.Client | undefined;

  beforeAll(async () => {
    second = new pg.Client({ connectionString: resolveTestDatabaseConnectionString() });
    await second.connect();
  });

  afterAll(async () => {
    await second?.end();
  });

  function secondConnection(): pg.Client {
    if (second === undefined) {
      throw new Error('the second connection opens in beforeAll');
    }
    return second;
  }

  async function createSession(identifier = '2026'): Promise<string> {
    return singleRow(
      await testDatabase.db
        .insert(legislativeSessions)
        .values({ level: 'state', identifier, name: `${identifier} Regular Session` })
        .returning({ id: legislativeSessions.id }),
      'session',
    ).id;
  }

  const billRow = (sessionId: string, number = 1001) =>
    ({
      level: 'state',
      source: 'openstates',
      sourceId: `ocd-bill/acceptance-${number}`,
      sessionId,
      chamber: 'house',
      billType: 'hb',
      number,
      identifier: `HB ${number}`,
      slug: `hb-${number}-2026`,
      title: `An act numbered ${number}`,
    }) as const;

  const voteRow = (sessionId: string, billId: string | null, sourceId: string) =>
    ({
      level: 'state',
      chamber: 'house',
      source: 'openstates',
      sourceId,
      sessionId,
      billId,
      votedOn: '2026-01-20',
      question: 'Passage',
      result: 'Passed',
    }) as const;

  /**
   * Runs `hold` in a transaction on the main connection, and while it is open tries to insert a
   * bill_action for `billId` on the second connection with a short lock_timeout. Resolves with the
   * outcome of that insert and how long it took.
   */
  async function childInsertWhile(
    billId: string,
    hold: (
      transaction: Parameters<Parameters<typeof testDatabase.db.transaction>[0]>[0],
    ) => Promise<void>,
  ): Promise<{ readonly outcome: 'inserted' | 'blocked'; readonly elapsedMillis: number }> {
    const client = secondConnection();
    return withTransaction(testDatabase.db, async (transaction) => {
      await hold(transaction);
      await client.query('begin');
      // Wall-clock by nature (M2-20): tells a lock wait from no wait; the bounds sit well clear of
      // the configured lock timeout, not a performance budget.
      const startedAt = Date.now();
      try {
        await client.query(`set local lock_timeout = '${CHILD_INSERT_WAIT_MILLIS}ms'`);
        await client.query(
          "insert into bill_actions (bill_id, sequence, acted_on, description, source_key) values ($1, 1, '2026-01-12', 'First reading', 'acceptance-probe')",
          [billId],
        );
        return { outcome: 'inserted' as const, elapsedMillis: Date.now() - startedAt };
      } catch (error) {
        if (findPostgresError(error)?.code === LOCK_NOT_AVAILABLE) {
          return { outcome: 'blocked' as const, elapsedMillis: Date.now() - startedAt };
        }
        throw error;
      } finally {
        await client.query('rollback');
      }
    });
  }

  describe('A1 / A9: row-lock strength of conflicting upserts', () => {
    it('an insert-only upsert on an existing bill does not block a concurrent child insert', async () => {
      const sessionId = await createSession();
      const [created] = await upsertBySourceKey(testDatabase.db, bills, [billRow(sessionId)], {
        managedColumns: [],
      });
      const billId = created?.id ?? '';

      const result = await childInsertWhile(billId, async (transaction) => {
        const [conflicted] = await upsertBySourceKey(transaction, bills, [billRow(sessionId)], {
          managedColumns: [],
        });
        expect(conflicted?.outcome).toBe('unchanged');
      });

      expect(result.outcome).toBe('inserted');
      expect(result.elapsedMillis).toBeLessThan(UNBLOCKED_UPPER_BOUND_MILLIS);
    });

    it('a batch of several conflicting bills inserted insert-only blocks none of their children', async () => {
      const sessionId = await createSession();
      const rows = [1001, 1002, 1003].map((number) => billRow(sessionId, number));
      const created = await upsertBySourceKey(testDatabase.db, bills, rows, { managedColumns: [] });

      for (const { id } of created) {
        const result = await childInsertWhile(id, async (transaction) => {
          await upsertBySourceKey(transaction, bills, rows, { managedColumns: [] });
        });
        expect(result.outcome, `bill ${id}`).toBe('inserted');
      }
    });

    it('managing slug locks the conflicting row FOR UPDATE: the child insert waits and times out', async () => {
      const sessionId = await createSession();
      const [created] = await upsertBySourceKey(testDatabase.db, bills, [billRow(sessionId)], {
        managedColumns: [],
      });

      const result = await childInsertWhile(created?.id ?? '', async (transaction) => {
        await upsertBySourceKey(transaction, bills, [billRow(sessionId)], {
          managedColumns: ['slug'],
        });
      });

      expect(result.outcome).toBe('blocked');
      expect(result.elapsedMillis).toBeGreaterThanOrEqual(CHILD_INSERT_WAIT_MILLIS - 200);
    });

    it('managing only non-key columns (title) also leaves the child insert unblocked', async () => {
      const sessionId = await createSession();
      const [created] = await upsertBySourceKey(testDatabase.db, bills, [billRow(sessionId)], {
        managedColumns: [],
      });

      const result = await childInsertWhile(created?.id ?? '', async (transaction) => {
        await upsertBySourceKey(
          transaction,
          bills,
          [{ ...billRow(sessionId), title: 'Retitled' }],
          {
            managedColumns: ['title'],
          },
        );
      });

      expect(result.outcome).toBe('inserted');
    });

    it('insert-only on a natural-keyed parent (legislative_sessions) does not block a bill insert', async () => {
      const sessionId = await createSession('2031');
      const client = secondConnection();

      const outcome = await withTransaction(testDatabase.db, async (transaction) => {
        await upsertByNaturalKey(
          transaction,
          legislativeSessions,
          [{ level: 'state', identifier: '2031', name: '2031 Regular Session' }],
          {
            conflictTarget: [legislativeSessions.level, legislativeSessions.identifier],
            managedColumns: [],
          },
        );
        await client.query('begin');
        try {
          await client.query(`set local lock_timeout = '${CHILD_INSERT_WAIT_MILLIS}ms'`);
          await client.query(
            "insert into bills (level, source, source_id, session_id, chamber, bill_type, number, identifier, slug, title) values ('state','openstates','ocd-bill/probe',$1,'house','hb',1,'HB 1','hb-1-2031','Probe')",
            [sessionId],
          );
          return 'inserted';
        } catch (error) {
          return findPostgresError(error)?.code === LOCK_NOT_AVAILABLE ? 'blocked' : String(error);
        } finally {
          await client.query('rollback');
        }
      });

      expect(outcome).toBe('inserted');
    });

    it('an insert-only upsert still does what it says: stored values untouched, nothing changed', async () => {
      const sessionId = await createSession();
      await upsertBySourceKey(testDatabase.db, bills, [billRow(sessionId)], { managedColumns: [] });
      const [before] = await testDatabase.db.select().from(bills);

      const [again] = await upsertBySourceKey(
        testDatabase.db,
        bills,
        [{ ...billRow(sessionId), title: 'Different', slug: 'different-slug' }],
        { managedColumns: [] },
      );
      const [after] = await testDatabase.db.select().from(bills);

      expect(again?.outcome).toBe('unchanged');
      expect(after).toEqual(before);
    });
  });

  describe('A7a: markRowsRemoved validates keepKeys before any statement', () => {
    const SOME_ID = '00000000-0000-0000-0000-0000000000aa';

    it.each([
      ['a null', ['v1', null]],
      ['undefined', [undefined]],
      ['an empty string', ['']],
      ['a number', [7]],
      ['a boolean', [true]],
      ['an object', [{ key: 'v1' }]],
      ['an array', [['v1']]],
      ['a lone null', [null]],
    ] as const)(
      'rejects %s with InvalidLoaderArgumentError (DB_INVALID_LOADER_ARGUMENT) and no statement',
      async (_label, keys) => {
        const marking = markRowsRemoved(untouchableExecutor(), {
          table: votes,
          scope: [{ column: votes.billId, value: SOME_ID }],
          keyColumn: votes.sourceId,
          keepKeys: keys as unknown as ReadonlyArray<string>,
        });
        await expect(marking).rejects.toBeInstanceOf(InvalidLoaderArgumentError);
        await expect(marking).rejects.toMatchObject({ code: 'DB_INVALID_LOADER_ARGUMENT' });
      },
    );

    it('a rejected call marks nothing: a null among keepKeys no longer "silently disables marking"', async () => {
      const sessionId = await createSession();
      const [bill] = await upsertBySourceKey(testDatabase.db, bills, [billRow(sessionId)], {
        managedColumns: [],
      });
      const billId = bill?.id ?? '';
      await upsertBySourceKey(
        testDatabase.db,
        votes,
        ['v1', 'v2', 'v3'].map((sourceId) => voteRow(sessionId, billId, sourceId)),
        { managedColumns: [] },
      );

      await expect(
        markRowsRemoved(testDatabase.db, {
          table: votes,
          scope: [{ column: votes.billId, value: billId }],
          keyColumn: votes.sourceId,
          keepKeys: ['v1', null] as unknown as ReadonlyArray<string>,
        }),
      ).rejects.toBeInstanceOf(InvalidLoaderArgumentError);

      const live = await testDatabase.db
        .select({ id: votes.id })
        .from(votes)
        .where(isNull(votes.removedAt));
      expect(live).toHaveLength(3);
    });

    it('valid keys mark exactly the others, and an empty list marks the whole scope', async () => {
      const sessionId = await createSession();
      const [bill] = await upsertBySourceKey(testDatabase.db, bills, [billRow(sessionId)], {
        managedColumns: [],
      });
      const billId = bill?.id ?? '';
      await upsertBySourceKey(
        testDatabase.db,
        votes,
        ['v1', 'v2', 'v3'].map((sourceId) => voteRow(sessionId, billId, sourceId)),
        { managedColumns: [] },
      );

      const partial = await markRowsRemoved(testDatabase.db, {
        table: votes,
        scope: [{ column: votes.billId, value: billId }],
        keyColumn: votes.sourceId,
        keepKeys: ['v1'],
      });
      expect([...partial.removedKeys].sort()).toEqual(['v2', 'v3']);

      const all = await markRowsRemoved(testDatabase.db, {
        table: votes,
        scope: [{ column: votes.billId, value: billId }],
        keyColumn: votes.sourceId,
        keepKeys: [],
      });
      expect(all.removedKeys).toEqual(['v1']);
    });
  });

  describe('A7d: markRowsRemoved needs a foreign-key column in its scope', () => {
    it.each([
      ['votes.source alone', () => [{ column: votes.source, value: 'openstates' }] as const],
      [
        'votes.source and votes.level',
        () =>
          [
            { column: votes.source, value: 'openstates' },
            { column: votes.level, value: 'state' },
          ] as const,
      ],
      [
        'votes.sourceId (a key, not a parent)',
        () => [{ column: votes.sourceId, value: 'v1' }] as const,
      ],
    ])(
      'rejects a scope of %s, naming the table and a foreign-key column, and touches nothing',
      async (_label, makeScope) => {
        const sessionId = await createSession();
        const [bill] = await upsertBySourceKey(testDatabase.db, bills, [billRow(sessionId)], {
          managedColumns: [],
        });
        await upsertBySourceKey(
          testDatabase.db,
          votes,
          [voteRow(sessionId, bill?.id ?? null, 'v1')],
          {
            managedColumns: [],
          },
        );

        const marking = markRowsRemoved(testDatabase.db, {
          table: votes,
          scope: makeScope(),
          keyColumn: votes.sourceId,
          keepKeys: [],
        });

        await expect(marking).rejects.toBeInstanceOf(InvalidLoaderArgumentError);
        await expect(marking).rejects.toMatchObject({ code: 'DB_INVALID_LOADER_ARGUMENT' });
        await expect(marking).rejects.toThrow(/votes/);
        await expect(marking).rejects.toThrow(/foreign-key/);
        const live = await testDatabase.db
          .select({ id: votes.id })
          .from(votes)
          .where(isNull(votes.removedAt));
        expect(live).toHaveLength(1);
      },
    );

    it('rejects with an untouchable executor too: the check precedes every statement', async () => {
      await expect(
        markRowsRemoved(untouchableExecutor(), {
          table: votes,
          scope: [{ column: votes.source, value: 'openstates' }],
          keyColumn: votes.sourceId,
          keepKeys: [],
        }),
      ).rejects.toBeInstanceOf(InvalidLoaderArgumentError);
    });

    it('accepts a foreign-key condition combined with a non-key one, and other parents stay untouched', async () => {
      const sessionId = await createSession();
      const [billOne, billTwo] = await upsertBySourceKey(
        testDatabase.db,
        bills,
        [billRow(sessionId, 1001), billRow(sessionId, 1002)],
        { managedColumns: [] },
      );
      await upsertBySourceKey(
        testDatabase.db,
        votes,
        [
          voteRow(sessionId, billOne?.id ?? null, 'a1'),
          voteRow(sessionId, billOne?.id ?? null, 'a2'),
          voteRow(sessionId, billTwo?.id ?? null, 'b1'),
          voteRow(sessionId, billTwo?.id ?? null, 'b2'),
        ],
        { managedColumns: [] },
      );

      const result = await markRowsRemoved(testDatabase.db, {
        table: votes,
        scope: [
          { column: votes.source, value: 'openstates' },
          { column: votes.billId, value: billOne?.id ?? '' },
        ],
        keyColumn: votes.sourceId,
        keepKeys: ['a1'],
      });

      expect(result.removedKeys).toEqual(['a2']);
      const live = await testDatabase.db
        .select({ sourceId: votes.sourceId })
        .from(votes)
        .where(isNull(votes.removedAt));
      expect(live.map((row) => row.sourceId).sort()).toEqual(['a1', 'b1', 'b2']);
    });

    it('a scope on an unknown parent id removes nothing', async () => {
      const sessionId = await createSession();
      await upsertBySourceKey(testDatabase.db, votes, [voteRow(sessionId, null, 'orphan')], {
        managedColumns: [],
      });

      const result = await markRowsRemoved(testDatabase.db, {
        table: votes,
        scope: [{ column: votes.sessionId, value: '11111111-1111-1111-1111-111111111111' }],
        keyColumn: votes.sourceId,
        keepKeys: [],
      });

      expect(result.removedKeys).toEqual([]);
    });
  });

  describe('M1-06 item: a scoped replace leaves another parent’s children untouched', () => {
    it('replacing one bill’s actions never marks, restores, or rewrites the other bill’s', async () => {
      const sessionId = await createSession();
      const [first, other] = await upsertBySourceKey(
        testDatabase.db,
        bills,
        [billRow(sessionId, 1001), billRow(sessionId, 1002)],
        { managedColumns: [] },
      );
      const action = (billId: string, key: string, sequence: number) => ({
        billId,
        sequence,
        actedOn: '2026-01-12',
        description: `Action ${key}`,
        sourceKey: key,
      });
      const firstId = first?.id ?? '';
      const otherId = other?.id ?? '';
      const replaceFor = (billId: string, keys: ReadonlyArray<string>) =>
        replaceChildSet(testDatabase.db, {
          table: billActions,
          parentColumn: billActions.billId,
          childKeyColumn: billActions.sourceKey,
          parentId: billId,
          rows: keys.map((key, index) => action(billId, key, index + 1)),
          managedColumns: ['sequence', 'actedOn', 'description'],
        });
      await replaceFor(firstId, ['k1', 'k2']);
      await replaceFor(otherId, ['k1', 'k2', 'k3']);
      const otherBefore = await testDatabase.db
        .select()
        .from(billActions)
        .where(eq(billActions.billId, otherId));

      await replaceFor(firstId, ['k1']);
      await replaceFor(firstId, []);

      const otherAfter = await testDatabase.db
        .select()
        .from(billActions)
        .where(eq(billActions.billId, otherId));
      expect(otherAfter).toEqual(otherBefore);
      expect(otherAfter.every((row) => row.removedAt === null)).toBe(true);
      const firstLive = await testDatabase.db
        .select()
        .from(billActions)
        .where(and(eq(billActions.billId, firstId), isNull(billActions.removedAt)));
      expect(firstLive).toEqual([]);
    });
  });
});
