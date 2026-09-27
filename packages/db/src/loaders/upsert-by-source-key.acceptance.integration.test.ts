/**
 * Independent acceptance tests for `upsertBySourceKey` against card M1-02's acceptance criterion:
 * "upsertBySourceKey and replaceChildSet loader primitives exist with integration tests proving
 * idempotency: running the same load twice yields identical row counts and identical ids."
 * Derived from the function's documented contract (packages/db/src/loaders/upsert-by-source-key.ts),
 * not from the implementer's own upsert-by-source-key.integration.test.ts.
 */
import { count, eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { DuplicateKeyInBatchError } from '../errors.js';
import { type LegislatorInsert, legislators } from '../schema/people.js';
import { singleRow } from '../testing/rows.js';
import { useTestDatabase } from '../testing/use-test-database.js';
import { type SourceKeyFields, upsertBySourceKey } from './upsert-by-source-key.js';

function legislator(
  sourceId: string,
  overrides: Partial<LegislatorInsert> = {},
): LegislatorInsert & SourceKeyFields {
  return {
    level: 'federal',
    source: 'congress_gov',
    sourceId,
    slug: `acceptance-${sourceId.toLowerCase()}`,
    displayName: `Acceptance ${sourceId}`,
    ...overrides,
  };
}

/** The columns `legislator()` rows own on conflict (`managedColumns` is required). */
const MANAGED = { managedColumns: ['slug', 'displayName'] } as const;
/** `MANAGED` plus the fields the overwrite test changes. */
const MANAGED_WITH_PARTY = {
  managedColumns: ['slug', 'displayName', 'party', 'isActive'],
} as const;

describe('upsertBySourceKey: acceptance (M1-02)', () => {
  const testDatabase = useTestDatabase();

  async function countRows(): Promise<number> {
    const [row] = await testDatabase.db.select({ value: count() }).from(legislators);
    return row?.value ?? 0;
  }

  it('running the same load twice yields identical ids and identical row counts', async () => {
    const rows = [legislator('T001'), legislator('T002')];
    const first = await upsertBySourceKey(testDatabase.db, legislators, rows, MANAGED);
    const second = await upsertBySourceKey(testDatabase.db, legislators, rows, MANAGED);

    expect(second.map((row) => row.id)).toEqual(first.map((row) => row.id));
    expect(second.every((row) => row.outcome !== 'inserted')).toBe(true);
    expect(await countRows()).toBe(2);
  });

  it('preserves created_at and leaves updated_at alone when the input is unchanged', async () => {
    const { db } = testDatabase;
    await upsertBySourceKey(db, legislators, [legislator('T003')], MANAGED);
    const before = singleRow(
      await db.select().from(legislators).where(eq(legislators.sourceId, 'T003')),
      'before',
    );

    await new Promise((resolve) => setTimeout(resolve, 5));
    await upsertBySourceKey(db, legislators, [legislator('T003')], MANAGED);

    const after = singleRow(
      await db.select().from(legislators).where(eq(legislators.sourceId, 'T003')),
      'after',
    );
    expect(after.id).toBe(before.id);
    expect(after.createdAt.getTime()).toBe(before.createdAt.getTime());
    // Contract changed in the review fix-up: an unchanged row is not rewritten, so updated_at
    // keeps its value (it used to be bumped on every conflict).
    expect(after.updatedAt.getTime()).toBe(before.updatedAt.getTime());
  });

  it('overwrites changed fields in place on conflict', async () => {
    const { db } = testDatabase;
    await upsertBySourceKey(
      db,
      legislators,
      [legislator('T004', { party: 'Republican', isActive: false })],
      MANAGED_WITH_PARTY,
    );
    await upsertBySourceKey(
      db,
      legislators,
      [legislator('T004', { party: 'Democratic', isActive: true })],
      MANAGED_WITH_PARTY,
    );

    const row = singleRow(
      await db.select().from(legislators).where(eq(legislators.sourceId, 'T004')),
      'row',
    );
    expect(row.party).toBe('Democratic');
    expect(row.isActive).toBe(true);
  });

  it('rejects a batch with a repeated (source, source_id) before writing anything', async () => {
    await expect(
      upsertBySourceKey(
        testDatabase.db,
        legislators,
        [legislator('T005'), legislator('T005', { slug: 'acceptance-t005-again' })],
        MANAGED,
      ),
    ).rejects.toThrow(DuplicateKeyInBatchError);
    expect(await countRows()).toBe(0);
  });

  it('rolls back the whole batch when one row fails a real database constraint mid-transaction', async () => {
    // Two different people (different source_ids, so the loader's own duplicate-key guard does not
    // fire) whose `slug` collides. With maxRowsPerStatement 1 the loader issues one INSERT per row
    // inside a single transaction, so the already-valid first row must be undone too when the
    // second row's insert hits `legislators_slug_unique` — proving nothing is partially applied.
    await expect(
      upsertBySourceKey(
        testDatabase.db,
        legislators,
        [legislator('T006', { slug: 'shared-slug' }), legislator('T007', { slug: 'shared-slug' })],
        { ...MANAGED, maxRowsPerStatement: 1 },
      ),
    ).rejects.toThrow();
    expect(await countRows()).toBe(0);
  });
});
