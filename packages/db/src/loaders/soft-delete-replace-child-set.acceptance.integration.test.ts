/**
 * M1-10 acceptance (independent of the implementer's tests): `replaceChildSet`'s soft-delete
 * contract (docs/design/M1-10-soft-deletes.md §3.7, §4.1, §6). Deliberately exercises
 * `bill_actions` (no `updated_at`) and `bill_versions` (has one) rather than the implementer's own
 * `replace-child-set.soft-delete.integration.test.ts`, which works mostly with `sponsorships`, so
 * this file cannot pass merely by repeating the fixtures the implementation was written against.
 */
import { and, eq, getTableColumns, sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import type { Database, DatabaseExecutor } from '../client.js';
import {
  type BillActionInsert,
  type BillVersionInsert,
  billActions,
  bills,
  billVersions,
  legislativeSessions,
} from '../schema/legislation.js';
import { votePositions, votes } from '../schema/votes.js';
import { withDeletesForbidden } from '../testing/forbid-deletes.js';
import { runWritersBehindLocks } from '../testing/lock-contention.js';
import { expectConstraintViolation } from '../testing/postgres-errors.js';
import { singleRow } from '../testing/rows.js';
import { resolveTestDatabaseConnectionString } from '../testing/test-database.js';
import { useTestDatabase } from '../testing/use-test-database.js';
import { withTransaction } from '../with-transaction.js';
import { replaceChildSet } from './replace-child-set.js';

const BILL_ACTION_MANAGED_COLUMNS = ['description'] as const;
const BILL_VERSION_MANAGED_COLUMNS = ['sequence', 'name'] as const;

describe('replaceChildSet: soft-delete contract (design §3.7, §4.1, §6)', () => {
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

  async function createBill(sessionId: string, number: number): Promise<string> {
    return singleRow(
      await testDatabase.db
        .insert(bills)
        .values({
          level: 'federal',
          source: 'congress_gov',
          sourceId: `119-hr-${number}`,
          sessionId,
          chamber: 'house',
          billType: 'hr',
          number,
          identifier: `H.R. ${number}`,
          slug: `hr-${number}-119`,
          title: `Bill ${number}`,
        })
        .returning({ id: bills.id }),
      'bill',
    ).id;
  }

  function action(
    billId: string,
    sourceKey: string,
    description = 'Referred to committee',
  ): BillActionInsert {
    return {
      billId,
      sequence: Number(sourceKey.replace(/\D/g, '')) || 1,
      actedOn: '2026-01-05',
      description,
      sourceKey,
    };
  }

  function replaceActions(
    executor: DatabaseExecutor,
    billId: string,
    rows: ReadonlyArray<BillActionInsert>,
    maxRowsPerStatement?: number,
  ) {
    return replaceChildSet(executor, {
      table: billActions,
      parentColumn: billActions.billId,
      childKeyColumn: billActions.sourceKey,
      parentId: billId,
      rows,
      managedColumns: BILL_ACTION_MANAGED_COLUMNS,
      ...(maxRowsPerStatement === undefined ? {} : { maxRowsPerStatement }),
    });
  }

  function version(
    billId: string,
    sourceKey: string,
    sequence: number,
    name: string,
  ): BillVersionInsert {
    return { billId, sourceKey, sequence, name };
  }

  function replaceVersions(billId: string, rows: ReadonlyArray<BillVersionInsert>) {
    return replaceChildSet(testDatabase.db, {
      table: billVersions,
      parentColumn: billVersions.billId,
      childKeyColumn: billVersions.sourceKey,
      parentId: billId,
      rows,
      managedColumns: BILL_VERSION_MANAGED_COLUMNS,
    });
  }

  async function liveActionsOf(billId: string) {
    return testDatabase.db
      .select()
      .from(billActions)
      .where(and(eq(billActions.billId, billId), sql`${billActions.removedAt} is null`))
      .orderBy(billActions.sourceKey);
  }

  async function allActionsOf(billId: string) {
    return testDatabase.db
      .select()
      .from(billActions)
      .where(eq(billActions.billId, billId))
      .orderBy(billActions.sourceKey);
  }

  describe('restore in place (AC 5: "remove then reappear restores the same row id")', () => {
    it('insert-only mode (managedColumns: []) restores a removed child, leaving its other columns as stored', async () => {
      const billId = await createBill(await createSession(), 1);
      const first = await replaceActions(testDatabase.db, billId, [
        action(billId, 'A1', 'Introduced'),
        action(billId, 'A2', 'Referred to committee'),
      ]);
      await replaceActions(testDatabase.db, billId, [action(billId, 'A1', 'Introduced')]); // A2 removed

      const restored = await replaceChildSet(testDatabase.db, {
        table: billActions,
        parentColumn: billActions.billId,
        childKeyColumn: billActions.sourceKey,
        parentId: billId,
        // Insert-only: even though the incoming row's description differs from what was stored,
        // managedColumns: [] means no column but removed_at is touched.
        rows: [action(billId, 'A1', 'Introduced'), action(billId, 'A2', 'A different description')],
        managedColumns: [],
      });

      expect(restored.rows.map((row) => row.outcome)).toEqual(['unchanged', 'restored']);
      expect(restored.restoredCount).toBe(1);
      const a2 = (await allActionsOf(billId)).find((row) => row.sourceKey === 'A2');
      expect(a2?.id).toBe(first.rows[1]?.id);
      expect(a2?.removedAt).toBeNull();
      // Insert-only: the stored description is untouched even though the incoming row's differs.
      expect(a2?.description).toBe('Referred to committee');
    });

    it('restores even when the incoming row is identical to what is stored: the unchanged-row skip never hides a removed row', async () => {
      const billId = await createBill(await createSession(), 2);
      await replaceVersions(billId, [version(billId, 'ih', 1, 'Introduced in House')]);
      await replaceVersions(billId, []); // removes it
      const removedRow = singleRow(
        await testDatabase.db
          .select({ ...getTableColumns(billVersions), xmin: sql<string>`xmin::text` })
          .from(billVersions)
          .where(eq(billVersions.billId, billId)),
        'removed version',
      );
      expect(removedRow.removedAt).not.toBeNull();

      const result = await replaceVersions(billId, [
        version(billId, 'ih', 1, 'Introduced in House'),
      ]);

      expect(result.rows).toEqual([{ id: removedRow.id, childKey: 'ih', outcome: 'restored' }]);
      expect(result.restoredCount).toBe(1);
      const after = singleRow(
        await testDatabase.db
          .select({ ...getTableColumns(billVersions), xmin: sql<string>`xmin::text` })
          .from(billVersions)
          .where(eq(billVersions.billId, billId)),
        'restored version',
      );
      expect(after.removedAt).toBeNull();
      // A managed column was unchanged, but restoring still writes: a new row version. (Not an
      // updated_at ordering, which flakes when the server's clock steps backwards.)
      expect(after.xmin).not.toBe(removedRow.xmin);
    });

    it('restores with changed managed columns in the same write: the new value applies, unmanaged columns keep their stored value', async () => {
      const billId = await createBill(await createSession(), 3);
      const first = await replaceVersions(billId, [
        version(billId, 'ih', 1, 'Introduced in House'),
      ]);
      await testDatabase.db
        .update(billVersions)
        .set({ textContent: 'SECTION 1. ...' }) // a later stage's column, unmanaged by this call
        .where(eq(billVersions.billId, billId));
      await replaceVersions(billId, []); // remove

      const result = await replaceVersions(billId, [
        version(billId, 'ih', 2, 'Introduced in House (corrected)'),
      ]);

      expect(result.rows).toEqual([{ id: first.rows[0]?.id, childKey: 'ih', outcome: 'restored' }]);
      const stored = singleRow(
        await testDatabase.db.select().from(billVersions).where(eq(billVersions.billId, billId)),
        'version',
      );
      expect(stored.name).toBe('Introduced in House (corrected)');
      expect(stored.sequence).toBe(2);
      expect(stored.textContent).toBe('SECTION 1. ...'); // unmanaged column survived the remove/restore
    });
  });

  describe('a stale row is marked once (AC 2: "only when it is still null")', () => {
    it('keeps its first removed_at and xmin through two more replacements that omit it', async () => {
      const billId = await createBill(await createSession(), 11);
      await replaceActions(testDatabase.db, billId, [action(billId, 'A1'), action(billId, 'A2')]);
      const firstRemoval = await replaceActions(testDatabase.db, billId, [action(billId, 'A1')]); // A2 removed
      expect(firstRemoval.removedCount).toBe(1);
      const markedOnce = singleRow(
        await testDatabase.db
          .select({ removedAt: billActions.removedAt, xmin: sql<string>`xmin::text` })
          .from(billActions)
          .where(eq(billActions.sourceKey, 'A2')),
        'A2 after first removal',
      );
      expect(markedOnce.removedAt).not.toBeNull();

      const secondReplacement = await replaceActions(testDatabase.db, billId, [
        action(billId, 'A1'),
      ]);
      const thirdReplacement = await replaceActions(testDatabase.db, billId, [
        action(billId, 'A1'),
      ]);

      expect(secondReplacement.removedCount).toBe(0);
      expect(thirdReplacement.removedCount).toBe(0);
      const stillMarked = singleRow(
        await testDatabase.db
          .select({ removedAt: billActions.removedAt, xmin: sql<string>`xmin::text` })
          .from(billActions)
          .where(eq(billActions.sourceKey, 'A2')),
        'A2 after two more replacements',
      );
      expect(stillMarked.removedAt?.getTime()).toBe(markedOnce.removedAt?.getTime());
      expect(stillMarked.xmin).toBe(markedOnce.xmin); // no new row version: nothing was written
    });
  });

  describe('removedCount / restoredCount on a mixed batch (AC 2, AC 5)', () => {
    it('reports exact counts across insert, update, unchanged, restore, and removal in one call', async () => {
      const billId = await createBill(await createSession(), 4);
      await replaceActions(testDatabase.db, billId, [
        action(billId, 'A1'),
        action(billId, 'A2'),
        action(billId, 'A3'),
        action(billId, 'A4'),
      ]);
      await replaceActions(testDatabase.db, billId, [
        action(billId, 'A1'),
        action(billId, 'A2'),
        action(billId, 'A3'),
      ]); // A4 removed

      const result = await replaceActions(testDatabase.db, billId, [
        action(billId, 'A1'), // unchanged
        { ...action(billId, 'A2'), description: 'Amended' }, // updated
        action(billId, 'A4'), // restored
        action(billId, 'A5'), // inserted
        // A3 is left out: newly removed by this call
      ]);

      expect(result.rows.map((row) => row.outcome)).toEqual([
        'unchanged',
        'updated',
        'restored',
        'inserted',
      ]);
      expect(result.removedCount).toBe(1); // A3
      expect(result.restoredCount).toBe(1); // A4
      const live = (await liveActionsOf(billId)).map((row) => row.sourceKey);
      expect(live.toSorted()).toEqual(['A1', 'A2', 'A4', 'A5']);
      const a3 = (await allActionsOf(billId)).find((row) => row.sourceKey === 'A3');
      expect(a3?.removedAt).not.toBeNull();
    });

    it('an empty rows array marks every live child removed and reports zero restored', async () => {
      const billId = await createBill(await createSession(), 5);
      await replaceActions(testDatabase.db, billId, [action(billId, 'A1'), action(billId, 'A2')]);

      const result = await replaceActions(testDatabase.db, billId, []);

      expect(result).toEqual({ rows: [], removedCount: 2, restoredCount: 0 });
      expect(await liveActionsOf(billId)).toHaveLength(0);
      expect(await allActionsOf(billId)).toHaveLength(2);
    });

    it('restoredCount and removedCount stay correct across a chunk boundary (maxRowsPerStatement)', async () => {
      const billId = await createBill(await createSession(), 6);
      const keys = ['A1', 'A2', 'A3', 'A4', 'A5', 'A6'];
      await replaceActions(
        testDatabase.db,
        billId,
        keys.map((key) => action(billId, key)),
        2,
      );
      // Remove A1..A3 by omitting them, keep A4..A6.
      await replaceActions(
        testDatabase.db,
        billId,
        ['A4', 'A5', 'A6'].map((key) => action(billId, key)),
        2,
      );

      // Restore A1 and A2 (chunk 1), leave A3 removed, keep A4 (chunk 2), drop A5 and A6 (now
      // removed too, since they are live coming in but omitted here), insert A7 (chunk 3):
      // removedCount must count A5 and A6, restoredCount must count A1 and A2, even though each
      // falls in a different two-row statement.
      const result = await replaceActions(
        testDatabase.db,
        billId,
        [action(billId, 'A1'), action(billId, 'A2'), action(billId, 'A4'), action(billId, 'A7')],
        2,
      );

      expect(result.restoredCount).toBe(2); // A1, A2
      expect(result.removedCount).toBe(2); // A5, A6
      const live = (await liveActionsOf(billId)).map((row) => row.sourceKey);
      expect(live.toSorted()).toEqual(['A1', 'A2', 'A4', 'A7']);
    });
  });

  describe('uniqueness across removal and restoration (AC 5)', () => {
    it('keeps exactly one row per (bill_id, source_key) through repeated remove/restore cycles, with the same id', async () => {
      const billId = await createBill(await createSession(), 7);
      const first = await replaceActions(testDatabase.db, billId, [action(billId, 'A1')]);
      const originalId = first.rows[0]?.id;

      await replaceActions(testDatabase.db, billId, []); // remove
      await replaceActions(testDatabase.db, billId, [action(billId, 'A1')]); // restore
      await replaceActions(testDatabase.db, billId, []); // remove again
      const final = await replaceActions(testDatabase.db, billId, [action(billId, 'A1')]); // restore again

      expect(final.rows[0]?.outcome).toBe('restored');
      expect(final.rows[0]?.id).toBe(originalId);
      const stored = await allActionsOf(billId);
      expect(stored).toHaveLength(1);
      expect(stored[0]?.id).toBe(originalId);
    });

    it("a raw insert that collides with a removed row's key still violates the unique constraint (it is a plain constraint, not a partial index)", async () => {
      const billId = await createBill(await createSession(), 8);
      await replaceActions(testDatabase.db, billId, [action(billId, 'A1')]);
      await replaceActions(testDatabase.db, billId, []); // A1 is now removed, but its key is still claimed

      await expectConstraintViolation(
        testDatabase.db.insert(billActions).values(action(billId, 'A1')),
        'bill_actions_bill_id_source_key_unique',
      );
    });
  });

  describe('rollback (attack list: "rollback leaves neither marks nor restores")', () => {
    it('a caller transaction that rolls back undoes both a new removal and a restore made in the same call', async () => {
      const billId = await createBill(await createSession(), 9);
      await replaceActions(testDatabase.db, billId, [action(billId, 'A1'), action(billId, 'A2')]);
      await replaceActions(testDatabase.db, billId, [action(billId, 'A1')]); // A2 removed
      const beforeRollback = await allActionsOf(billId);

      await withTransaction(testDatabase.db, async (transaction) => {
        // Restores A2 and removes A1, all inside a transaction the caller then rolls back.
        await replaceActions(transaction, billId, [action(billId, 'A2')]);
        transaction.rollback();
      }).catch(() => undefined);

      const afterRollback = await allActionsOf(billId);
      expect(afterRollback).toEqual(beforeRollback); // neither the new mark nor the restore stuck
      expect(afterRollback.find((row) => row.sourceKey === 'A1')?.removedAt).toBeNull();
      expect(afterRollback.find((row) => row.sourceKey === 'A2')?.removedAt).not.toBeNull();
    });
  });

  describe('no DELETE, even when marking every row removed (AC 2)', () => {
    it('wraps a full-lifecycle sequence (insert, remove, restore, remove-all) in withDeletesForbidden', async () => {
      const billId = await createBill(await createSession(), 10);
      await withDeletesForbidden(testDatabase.pool, ['bill_actions'], async () => {
        await replaceActions(testDatabase.db, billId, [action(billId, 'A1'), action(billId, 'A2')]);
        await replaceActions(testDatabase.db, billId, [action(billId, 'A1')]);
        await replaceActions(testDatabase.db, billId, [action(billId, 'A1'), action(billId, 'A2')]);
        await replaceActions(testDatabase.db, billId, []);
      });
      expect(await allActionsOf(billId)).toHaveLength(2);
    });
  });

  describe('concurrency: the child-set advisory lock is still taken (design §6; "its stale-row UPDATE can otherwise cross-lock")', () => {
    it("two concurrent replacements of one vote's positions serialize without deadlock, and one call's set wins whole", async () => {
      const sessionId = await createSession();
      const voteId = singleRow(
        await testDatabase.db
          .insert(votes)
          .values({
            level: 'federal',
            chamber: 'house',
            source: 'house_clerk',
            sourceId: '119-2-00042',
            sessionId,
            votedOn: '2026-03-01',
            question: 'On Passage',
            result: 'Passed',
          })
          .returning({ id: votes.id }),
        'vote',
      ).id;
      const position = (voterKey: string) => ({
        voteId,
        voterKey,
        voterName: voterKey,
        option: 'yes' as const,
        rawOption: 'Yea',
      });
      const replacePositions = (executor: DatabaseExecutor, voterKeys: ReadonlyArray<string>) =>
        replaceChildSet(executor, {
          table: votePositions,
          parentColumn: votePositions.voteId,
          childKeyColumn: votePositions.voterKey,
          parentId: voteId,
          rows: voterKeys.map(position),
          managedColumns: ['voterName', 'option', 'rawOption'],
        });
      await replacePositions(testDatabase.db, ['P1', 'P2', 'P3']);
      const lockPosition = (voterKey: string) => (transaction: DatabaseExecutor) =>
        transaction
          .select({ id: votePositions.id })
          .from(votePositions)
          .where(and(eq(votePositions.voteId, voteId), eq(votePositions.voterKey, voterKey)))
          .for('update');
      const keepOnly = (voterKey: string) => (database: Database) =>
        replacePositions(database, [voterKey]);

      // Writer A keeps P1 (marks P2, P3 removed); writer B keeps P2 (marks P1, P3 removed). P2 is
      // released first (A's stale row, which B needs to keep live), then P1 (B's stale row, which A
      // needs). Without the child-set lock this is a textbook cross-lock deadlock.
      const results = await runWritersBehindLocks({
        connectionString: resolveTestDatabaseConnectionString(),
        lockStages: [lockPosition('P2'), lockPosition('P1')],
        writers: [keepOnly('P1'), keepOnly('P2')],
      });

      expect(results.map((result) => result.removedCount).toSorted((a, b) => a - b)).toEqual([
        1, 2,
      ]);
      const liveNow = await testDatabase.db
        .select({ voterKey: votePositions.voterKey })
        .from(votePositions)
        .where(and(eq(votePositions.voteId, voteId), sql`${votePositions.removedAt} is null`));
      expect(liveNow).toHaveLength(1); // exactly one call's set is live, never a union of both
      const secondCaller = results.find((result) => result.removedCount === 1);
      expect(secondCaller?.rows[0]?.outcome).toBe('restored'); // its kept key had just been marked by the first caller
      expect(await testDatabase.db.$count(votePositions)).toBe(3); // nothing was ever deleted
    });
  });
});
