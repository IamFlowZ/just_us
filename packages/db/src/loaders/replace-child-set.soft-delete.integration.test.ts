/**
 * `replaceChildSet` under design rule 6 (M1-10 design §4.1, §6, §8.2): children missing from the
 * new set are marked removed and kept, and a child that reappears is restored in place with the
 * same id. Every case runs inside `withDeletesForbidden`, so a DELETE on either child table, even
 * one matching no row, fails the test.
 */
import { and, eq, getTableColumns, sql, TransactionRollbackError } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import type { Database, DatabaseExecutor } from '../client.js';
import { notRemoved } from '../removable-table.js';
import {
  type BillVersionInsert,
  bills,
  billVersions,
  legislativeSessions,
  type SponsorshipInsert,
  sponsorships,
} from '../schema/legislation.js';
import { withDeletesForbidden } from '../testing/forbid-deletes.js';
import { runWritersBehindLocks } from '../testing/lock-contention.js';
import { expectConstraintViolation } from '../testing/postgres-errors.js';
import { singleRow } from '../testing/rows.js';
import { resolveTestDatabaseConnectionString } from '../testing/test-database.js';
import { useTestDatabase } from '../testing/use-test-database.js';
import { withTransaction } from '../with-transaction.js';
import { CHILD_SET_ADVISORY_LOCK_NAMESPACE, computeChildSetLockKey } from './child-set-lock.js';
import type { ManagedColumnKey } from './managed-columns.js';
import { replaceChildSet } from './replace-child-set.js';

/** The child tables these tests replace; a DELETE on either fails the test. */
const SOFT_DELETED_TABLES = ['sponsorships', 'bill_versions'];
/** Every sponsorship column `sponsorship()` rows carry, owned on conflict. */
const SPONSORSHIP_MANAGED_COLUMNS = ['sponsorName', 'role', 'isPrimary', 'withdrawnOn'] as const;
/** What a version list owns; the text columns belong to the text fetcher. */
const VERSION_MANAGED_COLUMNS = ['sequence', 'name'] as const;
/** Long enough for `now()` to move between two transactions. */
const CLOCK_TICK_MILLIS = 5;

function sponsorship(
  billId: string,
  sourceKey: string,
  overrides: Partial<SponsorshipInsert> = {},
): SponsorshipInsert {
  return {
    billId,
    sourceKey,
    sponsorName: `Sponsor ${sourceKey}`,
    role: 'cosponsor',
    isPrimary: false,
    withdrawnOn: null,
    ...overrides,
  };
}

function version(
  billId: string,
  sourceKey: string,
  overrides: Partial<BillVersionInsert> = {},
): BillVersionInsert {
  return { billId, sourceKey, sequence: 1, name: `Version ${sourceKey}`, ...overrides };
}

function tick(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, CLOCK_TICK_MILLIS));
}

describe('replaceChildSet: soft deletes (design rule 6)', () => {
  const testDatabase = useTestDatabase();

  function forbidDeletes<T>(run: () => Promise<T>): Promise<T> {
    return withDeletesForbidden(testDatabase.pool, SOFT_DELETED_TABLES, run);
  }

  async function createBill(number: number): Promise<string> {
    const { db } = testDatabase;
    await db
      .insert(legislativeSessions)
      .values({ level: 'federal', identifier: '119', name: '119th Congress' })
      .onConflictDoNothing();
    const sessionId = singleRow(
      await db
        .select({ id: legislativeSessions.id })
        .from(legislativeSessions)
        .where(eq(legislativeSessions.identifier, '119')),
      'session',
    ).id;
    return singleRow(
      await db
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
      `bill ${number}`,
    ).id;
  }

  function replaceSponsorships(
    executor: DatabaseExecutor,
    billId: string,
    rows: ReadonlyArray<SponsorshipInsert>,
    maxRowsPerStatement?: number,
  ) {
    return replaceChildSet(executor, {
      table: sponsorships,
      parentColumn: sponsorships.billId,
      childKeyColumn: sponsorships.sourceKey,
      parentId: billId,
      rows,
      managedColumns: SPONSORSHIP_MANAGED_COLUMNS,
      ...(maxRowsPerStatement === undefined ? {} : { maxRowsPerStatement }),
    });
  }

  function replaceVersions(
    executor: DatabaseExecutor,
    billId: string,
    rows: ReadonlyArray<BillVersionInsert>,
    managedColumns: ReadonlyArray<ManagedColumnKey<typeof billVersions>> = VERSION_MANAGED_COLUMNS,
  ) {
    return replaceChildSet(executor, {
      table: billVersions,
      parentColumn: billVersions.billId,
      childKeyColumn: billVersions.sourceKey,
      parentId: billId,
      rows,
      managedColumns,
    });
  }

  /** Every stored sponsorship of the bill, removed ones included, with its row version (xmin). */
  async function storedSponsorships(billId: string) {
    return testDatabase.db
      .select({ ...getTableColumns(sponsorships), xmin: sql<string>`xmin::text` })
      .from(sponsorships)
      .where(eq(sponsorships.billId, billId))
      .orderBy(sponsorships.sourceKey);
  }

  /** Every stored version of the bill, removed ones included, with its row version (xmin). */
  async function storedVersions(billId: string) {
    return testDatabase.db
      .select({ ...getTableColumns(billVersions), xmin: sql<string>`xmin::text` })
      .from(billVersions)
      .where(eq(billVersions.billId, billId))
      .orderBy(billVersions.sourceKey);
  }

  async function storedVersion(billId: string, sourceKey: string) {
    return singleRow(
      (await storedVersions(billId)).filter((row) => row.sourceKey === sourceKey),
      `version ${sourceKey}`,
    );
  }

  async function storedSponsorship(billId: string, sourceKey: string) {
    return singleRow(
      (await storedSponsorships(billId)).filter((row) => row.sourceKey === sourceKey),
      `sponsorship ${sourceKey}`,
    );
  }

  async function liveSponsorshipKeys(billId: string): Promise<ReadonlyArray<string>> {
    const live = await testDatabase.db
      .select({ sourceKey: sponsorships.sourceKey })
      .from(sponsorships)
      .where(and(eq(sponsorships.billId, billId), notRemoved(sponsorships)))
      .orderBy(sponsorships.sourceKey);
    return live.map((row) => row.sourceKey);
  }

  it("1. marks stale children removed at the transaction's now(), and deletes none", async () => {
    const billId = await createBill(1);
    const { db } = testDatabase;

    const { replacement, marks } = await forbidDeletes(async () => {
      await replaceSponsorships(
        db,
        billId,
        ['C001', 'C002', 'C003'].map((key) => sponsorship(billId, key)),
      );
      return withTransaction(db, async (transaction) => {
        // Later than the transaction's start, so a statement or clock time would differ.
        await tick();
        const replacement = await replaceSponsorships(transaction, billId, [
          sponsorship(billId, 'C001'),
        ]);
        const marks = await transaction
          .select({
            sourceKey: sponsorships.sourceKey,
            // Compared in SQL: timestamptz has microseconds, a JavaScript Date only milliseconds.
            removedAtIsTransactionNow: sql<boolean | null>`${sponsorships.removedAt} = now()`,
          })
          .from(sponsorships)
          .where(eq(sponsorships.billId, billId))
          .orderBy(sponsorships.sourceKey);
        return { replacement, marks };
      });
    });

    expect(replacement.removedCount).toBe(2);
    expect(marks).toEqual([
      { sourceKey: 'C001', removedAtIsTransactionNow: null },
      { sourceKey: 'C002', removedAtIsTransactionNow: true },
      { sourceKey: 'C003', removedAtIsTransactionNow: true },
    ]);
    expect(await storedSponsorships(billId)).toHaveLength(3);
  });

  it('2. sets the mark only while it is null: a removed child keeps its first removed_at and row version', async () => {
    const billId = await createBill(1);
    const { db } = testDatabase;
    await forbidDeletes(async () => {
      await replaceSponsorships(db, billId, [
        sponsorship(billId, 'C001'),
        sponsorship(billId, 'C002'),
      ]);
      await replaceSponsorships(db, billId, [sponsorship(billId, 'C001')]);
    });
    const firstMark = await storedSponsorship(billId, 'C002');
    await tick();

    const later = await forbidDeletes(async () => [
      await replaceSponsorships(db, billId, [sponsorship(billId, 'C001')]),
      await replaceSponsorships(db, billId, [
        sponsorship(billId, 'C001'),
        sponsorship(billId, 'C009'),
      ]),
    ]);

    expect(later.map((replacement) => replacement.removedCount)).toEqual([0, 0]);
    expect(firstMark.removedAt).toBeInstanceOf(Date);
    expect(await storedSponsorship(billId, 'C002')).toEqual(firstMark);
  });

  it('3. replacing with the same set twice is a no-op: nothing written, live or removed', async () => {
    const billId = await createBill(1);
    const { db } = testDatabase;
    const rows = [version(billId, 'ih', { sequence: 1 }), version(billId, 'eh', { sequence: 2 })];
    await forbidDeletes(async () => {
      await replaceVersions(db, billId, [...rows, version(billId, 'enr', { sequence: 3 })]);
      await replaceVersions(db, billId, rows);
    });
    const before = await storedVersions(billId);
    await tick();

    const again = await forbidDeletes(() => replaceVersions(db, billId, rows));

    expect(again.removedCount).toBe(0);
    expect(again.restoredCount).toBe(0);
    expect(again.rows.map((row) => row.outcome)).toEqual(['unchanged', 'unchanged']);
    // Every column (updated_at and removed_at included) and every row version are as they were.
    expect(await storedVersions(billId)).toEqual(before);
    expect(before.find((row) => row.sourceKey === 'enr')?.removedAt).toBeInstanceOf(Date);
  });

  it('4. a child removed and then back in the set is restored with the same id', async () => {
    const billId = await createBill(1);
    const { db } = testDatabase;

    const [first, removal, reappearance] = await forbidDeletes(async () => [
      await replaceSponsorships(db, billId, [
        sponsorship(billId, 'C001'),
        sponsorship(billId, 'C002'),
      ]),
      await replaceSponsorships(db, billId, [sponsorship(billId, 'C001')]),
      await replaceSponsorships(db, billId, [
        sponsorship(billId, 'C001'),
        sponsorship(billId, 'C002'),
      ]),
    ]);

    expect(removal?.removedCount).toBe(1);
    expect(reappearance?.rows).toEqual([
      { id: first?.rows[0]?.id, childKey: 'C001', outcome: 'unchanged' },
      { id: first?.rows[1]?.id, childKey: 'C002', outcome: 'restored' },
    ]);
    expect(reappearance?.restoredCount).toBe(1);
    expect(reappearance?.removedCount).toBe(0);
    expect((await storedSponsorship(billId, 'C002')).removedAt).toBeNull();
    expect(await storedSponsorships(billId)).toHaveLength(2);
  });

  it('5. a child that reappears unchanged is restored, not skipped as unchanged, and written once', async () => {
    const billId = await createBill(1);
    const { db } = testDatabase;
    const rows = [sponsorship(billId, 'C001'), sponsorship(billId, 'C002')];
    await forbidDeletes(async () => {
      await replaceSponsorships(db, billId, rows);
      await replaceSponsorships(db, billId, [sponsorship(billId, 'C001')]);
    });
    const removed = await storedSponsorship(billId, 'C002');

    const [restoring, repeat] = await forbidDeletes(async () => [
      await replaceSponsorships(db, billId, rows),
      await replaceSponsorships(db, billId, rows),
    ]);

    expect(restoring?.rows.map((row) => row.outcome)).toEqual(['unchanged', 'restored']);
    const restored = await storedSponsorship(billId, 'C002');
    expect(restored.xmin).not.toBe(removed.xmin);
    expect(restored.removedAt).toBeNull();
    // A restore is idempotent: the next identical run finds it live and writes nothing.
    expect(repeat?.rows.map((row) => row.outcome)).toEqual(['unchanged', 'unchanged']);
    expect(repeat?.restoredCount).toBe(0);
    expect(await storedSponsorship(billId, 'C002')).toEqual(restored);
  });

  it('6. a child that reappears changed is restored and updated in one write; unmanaged columns keep their values', async () => {
    const billId = await createBill(1);
    const { db } = testDatabase;
    await forbidDeletes(() =>
      replaceVersions(db, billId, [version(billId, 'ih'), version(billId, 'eh', { sequence: 2 })]),
    );
    // The text fetcher, a later stage, owns these columns.
    await db
      .update(billVersions)
      .set({ textContent: 'SECTION 1. ...', textSha256: 'abc123' })
      .where(and(eq(billVersions.billId, billId), eq(billVersions.sourceKey, 'eh')));
    await forbidDeletes(() => replaceVersions(db, billId, [version(billId, 'ih')]));
    const removed = await storedVersion(billId, 'eh');

    const reappearance = await forbidDeletes(() =>
      replaceVersions(db, billId, [
        version(billId, 'ih'),
        version(billId, 'eh', { sequence: 2, name: 'Engrossed (corrected)' }),
      ]),
    );

    expect(reappearance.rows[1]).toEqual({ id: removed.id, childKey: 'eh', outcome: 'restored' });
    const restored = await storedVersion(billId, 'eh');
    expect(restored).toMatchObject({
      id: removed.id,
      name: 'Engrossed (corrected)',
      textContent: 'SECTION 1. ...',
      textSha256: 'abc123',
      removedAt: null,
    });
  });

  it('7. insert-only mode restores a removed child and leaves every other column as stored', async () => {
    const billId = await createBill(1);
    const { db } = testDatabase;
    await forbidDeletes(async () => {
      await replaceVersions(db, billId, [
        version(billId, 'ih'),
        version(billId, 'eh', { name: 'Engrossed' }),
      ]);
      await replaceVersions(db, billId, [version(billId, 'ih')]);
    });
    const removed = await storedVersion(billId, 'eh');

    const reappearance = await forbidDeletes(() =>
      replaceVersions(
        db,
        billId,
        [
          version(billId, 'ih', { name: 'Would overwrite' }),
          version(billId, 'eh', { name: 'Would overwrite' }),
        ],
        [],
      ),
    );

    expect(reappearance.rows.map((row) => row.outcome)).toEqual(['unchanged', 'restored']);
    const restored = await storedVersion(billId, 'eh');
    expect(restored.name).toBe('Engrossed');
    expect(restored.removedAt).toBeNull();
    expect(restored.xmin).not.toBe(removed.xmin);
    expect((await storedVersion(billId, 'ih')).name).toBe('Version ih');
  });

  it('8. stamps updated_at on removal and on restoration where the table has it', async () => {
    const billId = await createBill(1);
    const { db } = testDatabase;
    await forbidDeletes(() =>
      replaceVersions(db, billId, [version(billId, 'ih'), version(billId, 'eh')]),
    );
    const inserted = await storedVersion(billId, 'eh');
    const untouched = await storedVersion(billId, 'ih');

    await forbidDeletes(() => replaceVersions(db, billId, [version(billId, 'ih')]));
    const removed = await storedVersion(billId, 'eh');
    await forbidDeletes(() =>
      replaceVersions(db, billId, [version(billId, 'ih'), version(billId, 'eh')]),
    );
    const restored = await storedVersion(billId, 'eh');

    // The row version, not updated_at ordering: the server's now() can step backwards on a VM
    // clock (88 ms observed) or repeat within a millisecond.
    // Removal stamps updated_at with the same instant as removed_at.
    expect(removed.xmin).not.toBe(inserted.xmin);
    expect(removed.removedAt).toEqual(removed.updatedAt);
    expect(restored.xmin).not.toBe(removed.xmin);
    expect(restored.removedAt).toBeNull();
    expect(await storedVersion(billId, 'ih')).toEqual(untouched);

    // sponsorships has no updated_at: removal and restoration work the same without it.
    expect(Object.hasOwn(getTableColumns(sponsorships), 'updatedAt')).toBe(false);
    const [, removal, restoration] = await forbidDeletes(async () => [
      await replaceSponsorships(db, billId, [
        sponsorship(billId, 'C001'),
        sponsorship(billId, 'C002'),
      ]),
      await replaceSponsorships(db, billId, [sponsorship(billId, 'C001')]),
      await replaceSponsorships(db, billId, [
        sponsorship(billId, 'C001'),
        sponsorship(billId, 'C002'),
      ]),
    ]);
    expect(removal?.removedCount).toBe(1);
    expect(restoration?.restoredCount).toBe(1);
  });

  it('9. a mixed batch across chunks reports inserted, updated, unchanged, and restored in input order', async () => {
    const billId = await createBill(1);
    const { db } = testDatabase;
    const first = await forbidDeletes(async () => {
      const inserted = await replaceSponsorships(
        db,
        billId,
        ['C1', 'C2', 'C3', 'C4', 'C5'].map((key) => sponsorship(billId, key)),
        2,
      );
      await replaceSponsorships(
        db,
        billId,
        ['C1', 'C2', 'C3'].map((key) => sponsorship(billId, key)),
        2,
      );
      return inserted;
    });

    const mixed = await forbidDeletes(() =>
      replaceSponsorships(
        db,
        billId,
        [
          sponsorship(billId, 'C5'),
          sponsorship(billId, 'C2', { withdrawnOn: '2026-03-01' }),
          sponsorship(billId, 'C1'),
          sponsorship(billId, 'C6'),
          sponsorship(billId, 'C4', { role: 'original cosponsor' }),
        ],
        2,
      ),
    );

    expect(mixed.rows.map(({ childKey, outcome }) => `${childKey}:${outcome}`)).toEqual([
      'C5:restored',
      'C2:updated',
      'C1:unchanged',
      'C6:inserted',
      'C4:restored',
    ]);
    expect(mixed.removedCount).toBe(1);
    expect(mixed.restoredCount).toBe(2);
    const firstIds = new Map(first.rows.map((row) => [row.childKey, row.id]));
    for (const row of mixed.rows.filter(({ childKey }) => childKey !== 'C6')) {
      expect(row.id, row.childKey).toBe(firstIds.get(row.childKey));
    }
    expect((await storedSponsorship(billId, 'C4')).role).toBe('original cosponsor');
    expect(await liveSponsorshipKeys(billId)).toEqual(['C1', 'C2', 'C4', 'C5', 'C6']);
  });

  it('10. unique constraints hold: a removed row keeps its key, and restoring never duplicates it', async () => {
    const billId = await createBill(1);
    const { db } = testDatabase;
    const both = [sponsorship(billId, 'C001'), sponsorship(billId, 'C002')];
    const first = await forbidDeletes(async () => {
      const inserted = await replaceSponsorships(db, billId, both);
      await replaceSponsorships(db, billId, [sponsorship(billId, 'C001')]);
      return inserted;
    });

    await expectConstraintViolation(
      db.insert(sponsorships).values(sponsorship(billId, 'C002')),
      'sponsorships_bill_id_source_key_unique',
    );
    await forbidDeletes(async () => {
      await replaceSponsorships(db, billId, both);
      await replaceSponsorships(db, billId, [sponsorship(billId, 'C001')]);
      await replaceSponsorships(db, billId, both);
    });

    const stored = await storedSponsorships(billId);
    expect(stored.map(({ id, sourceKey, removedAt }) => ({ id, sourceKey, removedAt }))).toEqual([
      { id: first.rows[0]?.id, sourceKey: 'C001', removedAt: null },
      { id: first.rows[1]?.id, sourceKey: 'C002', removedAt: null },
    ]);
  });

  it('11. still takes the child-set advisory lock first: a writer waits for its holder', async () => {
    const billId = await createBill(1);
    const { db } = testDatabase;
    await forbidDeletes(() =>
      replaceSponsorships(db, billId, [sponsorship(billId, 'C001'), sponsorship(billId, 'C002')]),
    );
    const holdChildSetLock = (transaction: DatabaseExecutor) =>
      transaction.execute(
        sql`select pg_advisory_xact_lock(${CHILD_SET_ADVISORY_LOCK_NAMESPACE}, ${computeChildSetLockKey('sponsorships', billId)})`,
      );

    // The writer is observed blocked on the lock, and completes once its holder commits.
    const [replacement] = await forbidDeletes(() =>
      runWritersBehindLocks({
        connectionString: resolveTestDatabaseConnectionString(),
        lockStages: [holdChildSetLock],
        writers: [
          (database: Database) =>
            replaceSponsorships(database, billId, [sponsorship(billId, 'C002')]),
        ],
      }),
    );

    expect(replacement?.removedCount).toBe(1);
    expect(await liveSponsorshipKeys(billId)).toEqual(['C002']);
  });

  it("12. rolls back its marks and restorations with the caller's transaction", async () => {
    const billId = await createBill(1);
    const { db } = testDatabase;
    await forbidDeletes(async () => {
      await replaceSponsorships(db, billId, [
        sponsorship(billId, 'C001'),
        sponsorship(billId, 'C002'),
      ]);
      await replaceSponsorships(db, billId, [sponsorship(billId, 'C001')]);
    });
    const before = await storedSponsorships(billId);

    await forbidDeletes(() =>
      expect(
        withTransaction(db, async (transaction) => {
          // Marks C001, restores C002, inserts C003; then the caller gives up.
          const replacement = await replaceSponsorships(transaction, billId, [
            sponsorship(billId, 'C002'),
            sponsorship(billId, 'C003'),
          ]);
          expect(replacement.removedCount).toBe(1);
          expect(replacement.restoredCount).toBe(1);
          transaction.rollback();
        }),
      ).rejects.toThrow(TransactionRollbackError),
    );

    expect(await storedSponsorships(billId)).toEqual(before);
    expect(await liveSponsorshipKeys(billId)).toEqual(['C001']);
  });

  it("13. leaves another parent's children, live or removed, untouched", async () => {
    const billX = await createBill(1);
    const billY = await createBill(2);
    const { db } = testDatabase;
    await forbidDeletes(async () => {
      await replaceSponsorships(db, billX, [
        sponsorship(billX, 'C001'),
        sponsorship(billX, 'C002'),
      ]);
      await replaceSponsorships(db, billX, [sponsorship(billX, 'C001')]);
      await replaceSponsorships(db, billY, [
        sponsorship(billY, 'C001'),
        sponsorship(billY, 'C002'),
      ]);
    });
    const otherParent = await storedSponsorships(billX);

    await forbidDeletes(async () => {
      await replaceSponsorships(db, billY, []);
      await replaceSponsorships(db, billY, [
        sponsorship(billY, 'C001'),
        sponsorship(billY, 'C002'),
      ]);
    });

    expect(await storedSponsorships(billX)).toEqual(otherParent);
    expect(otherParent.map((row) => row.removedAt === null)).toEqual([true, false]);
  });

  it('14. an empty set marks every live child removed; already removed ones keep their mark, and nothing is deleted', async () => {
    const billId = await createBill(1);
    const { db } = testDatabase;
    await forbidDeletes(async () => {
      await replaceSponsorships(
        db,
        billId,
        ['C001', 'C002', 'C003'].map((key) => sponsorship(billId, key)),
      );
      await replaceSponsorships(db, billId, [sponsorship(billId, 'C001')]);
    });
    const earlierMarks = (await storedSponsorships(billId)).filter(
      (row) => row.sourceKey !== 'C001',
    );
    await tick();

    const emptied = await forbidDeletes(() => replaceSponsorships(db, billId, []));

    expect(emptied).toEqual({ rows: [], removedCount: 1, restoredCount: 0 });
    const stored = await storedSponsorships(billId);
    expect(stored).toHaveLength(3);
    expect(stored.every((row) => row.removedAt instanceof Date)).toBe(true);
    expect(stored.filter((row) => row.sourceKey !== 'C001')).toEqual(earlierMarks);
    expect(await liveSponsorshipKeys(billId)).toEqual([]);
  });
});
