/**
 * Round 2 (delta): the same "omitted = untouched" and per-row outcome contract as
 * `upsert-by-source-key.round2.integration.test.ts`, but for `replaceChildSet`'s child-set
 * semantics: id-stable updates, `removedCount` for rows dropped from the new set (marked removed
 * since M1-10, never deleted), and the `managedColumns: []` insert-only mode explicitly called out
 * for child tables in the review.
 * Uses `bill_versions` because it is the child table the review named (`text_content` erasure)
 * and the only child table with `updated_at`, so xmin/updated_at can prove "not written".
 */
import { and, eq, getTableColumns, sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { notRemoved } from '../removable-table.js';
import {
  type BillVersionInsert,
  bills,
  billVersions,
  legislativeSessions,
} from '../schema/legislation.js';
import { singleRow } from '../testing/rows.js';
import { useTestDatabase } from '../testing/use-test-database.js';
import { replaceChildSet } from './replace-child-set.js';
import { countUpsertOutcomes } from './upsert-outcome.js';

function versionRow(
  billId: string,
  sourceKey: string,
  overrides: Partial<BillVersionInsert> = {},
): BillVersionInsert {
  return { billId, sequence: 1, sourceKey, name: `Version ${sourceKey}`, ...overrides };
}

describe('replaceChildSet: round 2 (loader contract delta)', () => {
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

  async function createBill(sessionId: string, sourceId: string): Promise<string> {
    return singleRow(
      await testDatabase.db
        .insert(bills)
        .values({
          level: 'federal',
          source: 'congress_gov',
          sourceId,
          sessionId,
          chamber: 'house',
          billType: 'hr',
          number: 1000,
          identifier: `H.R. ${sourceId}`,
          slug: `hr-${sourceId.toLowerCase()}-119`,
          title: `Bill ${sourceId}`,
        })
        .returning({ id: bills.id }),
      'bill',
    ).id;
  }

  /** Stored version plus `xmin`, which changes whenever Postgres writes a new row version. */
  async function selectVersion(billId: string, sourceKey: string) {
    return singleRow(
      await testDatabase.db
        .select({ ...getTableColumns(billVersions), xmin: sql<string>`xmin::text` })
        .from(billVersions)
        .where(and(eq(billVersions.billId, billId), eq(billVersions.sourceKey, sourceKey))),
      `version ${sourceKey}`,
    );
  }

  /** Whether the version exists at all, removed or live. */
  async function versionExists(billId: string, sourceKey: string): Promise<boolean> {
    const rows = await testDatabase.db
      .select({ id: billVersions.id })
      .from(billVersions)
      .where(and(eq(billVersions.billId, billId), eq(billVersions.sourceKey, sourceKey)));
    return rows.length > 0;
  }

  describe('managedColumns semantics', () => {
    it('re-syncing versions without text_content leaves previously fetched text intact', async () => {
      const sessionId = await createSession();
      const billId = await createBill(sessionId, 'B1');
      const syncManaged = ['name', 'publishedOn'] as const;

      await replaceChildSet(testDatabase.db, {
        table: billVersions,
        parentColumn: billVersions.billId,
        childKeyColumn: billVersions.sourceKey,
        parentId: billId,
        rows: [
          versionRow(billId, 'ih', { name: 'Introduced in House', publishedOn: '2026-01-05' }),
        ],
        managedColumns: syncManaged,
      });
      // A later hydration stage fetches the text; the version sync must never touch this column.
      await testDatabase.db
        .update(billVersions)
        .set({ textContent: 'Be it enacted...', textSha256: 'abc123' })
        .where(eq(billVersions.sourceKey, 'ih'));
      const before = await selectVersion(billId, 'ih');

      const result = await replaceChildSet(testDatabase.db, {
        table: billVersions,
        parentColumn: billVersions.billId,
        childKeyColumn: billVersions.sourceKey,
        parentId: billId,
        rows: [
          versionRow(billId, 'ih', {
            name: 'Introduced in House (corrected)',
            publishedOn: '2026-01-05',
          }),
        ],
        managedColumns: syncManaged,
      });
      const after = await selectVersion(billId, 'ih');

      expect(result.rows[0]?.outcome).toBe('updated');
      expect(after.textContent).toBe(before.textContent);
      expect(after.textSha256).toBe(before.textSha256);
      expect(after.name).toBe('Introduced in House (corrected)');
      expect(after.id).toBe(before.id);
    });

    it('managedColumns: [] leaves surviving children exactly as stored even when the payload differs', async () => {
      const sessionId = await createSession();
      const billId = await createBill(sessionId, 'B3');
      await replaceChildSet(testDatabase.db, {
        table: billVersions,
        parentColumn: billVersions.billId,
        childKeyColumn: billVersions.sourceKey,
        parentId: billId,
        rows: [versionRow(billId, 'ih', { name: 'Introduced' })],
        managedColumns: ['name'],
      });
      const before = await selectVersion(billId, 'ih');

      const result = await replaceChildSet(testDatabase.db, {
        table: billVersions,
        parentColumn: billVersions.billId,
        childKeyColumn: billVersions.sourceKey,
        parentId: billId,
        rows: [
          versionRow(billId, 'ih', { name: 'Different name' }),
          versionRow(billId, 'eh', { name: 'New version' }),
        ],
        managedColumns: [],
      });
      const after = await selectVersion(billId, 'ih');

      expect(result.rows.find((row) => row.childKey === 'ih')?.outcome).toBe('unchanged');
      expect(after.name).toBe(before.name);
      expect(after.updatedAt.getTime()).toBe(before.updatedAt.getTime());
      expect(result.rows.find((row) => row.childKey === 'eh')?.outcome).toBe('inserted');
      expect(result.removedCount).toBe(0);
    });
  });

  describe('outcomes and removedCount', () => {
    it('reports inserted/updated/unchanged per row, marks rows dropped from the set removed, and leaves survivors id-stable', async () => {
      const sessionId = await createSession();
      const billId = await createBill(sessionId, 'B2');
      const managed = ['name'] as const;

      await replaceChildSet(testDatabase.db, {
        table: billVersions,
        parentColumn: billVersions.billId,
        childKeyColumn: billVersions.sourceKey,
        parentId: billId,
        rows: [
          versionRow(billId, 'ih', { sequence: 1 }),
          versionRow(billId, 'eh', { sequence: 2 }),
          versionRow(billId, 'enr', { sequence: 3 }),
        ],
        managedColumns: managed,
      });
      const ihBefore = await selectVersion(billId, 'ih');
      await new Promise((resolve) => setTimeout(resolve, 5));

      const result = await replaceChildSet(testDatabase.db, {
        table: billVersions,
        parentColumn: billVersions.billId,
        childKeyColumn: billVersions.sourceKey,
        parentId: billId,
        rows: [
          versionRow(billId, 'ih', { sequence: 1 }), // unchanged
          versionRow(billId, 'eh', { sequence: 2, name: 'Engrossed (corrected)' }), // updated
          versionRow(billId, 'rh', { sequence: 4 }), // new; 'enr' is dropped below -> removed
        ],
        managedColumns: managed,
      });

      expect(result.rows.map((row) => row.outcome)).toEqual(['unchanged', 'updated', 'inserted']);
      expect(result.removedCount).toBe(1);

      const live = await testDatabase.db
        .select({ sourceKey: billVersions.sourceKey })
        .from(billVersions)
        .where(and(eq(billVersions.billId, billId), notRemoved(billVersions)));
      expect(new Set(live.map((row) => row.sourceKey))).toEqual(new Set(['ih', 'eh', 'rh']));

      const ihAfter = await selectVersion(billId, 'ih');
      expect(ihAfter.id).toBe(ihBefore.id);
      expect(ihAfter.xmin).toBe(ihBefore.xmin);
      expect(ihAfter.updatedAt.getTime()).toBe(ihBefore.updatedAt.getTime());
      // Dropped from the set: still stored, marked removed, never deleted.
      expect(await versionExists(billId, 'enr')).toBe(true);
      expect((await selectVersion(billId, 'enr')).removedAt).toBeInstanceOf(Date);

      expect(countUpsertOutcomes(result.rows)).toEqual({
        inserted: 1,
        updated: 1,
        unchanged: 1,
        restored: 0,
      });
    });
  });
});
