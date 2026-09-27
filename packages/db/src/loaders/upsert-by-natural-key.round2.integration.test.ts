/**
 * Round 2 (delta): round 1's `upsert-by-natural-key.integration.test.ts` exercises
 * `legislative_sessions` and, for `legislator_identifiers`, its *primary key*
 * `(legislator_id, scheme)`. This file targets the *other* unique constraint on
 * `legislator_identifiers`, `(scheme, value)` — reassigning which legislator a given
 * scheme/value pair belongs to on conflict — which the loader contract must handle identically.
 */
import { and, eq, getTableColumns, sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { legislatorIdentifiers, legislators } from '../schema/people.js';
import { singleRow } from '../testing/rows.js';
import { useTestDatabase } from '../testing/use-test-database.js';
import { upsertByNaturalKey } from './upsert-by-natural-key.js';

describe('upsertByNaturalKey on legislator_identifiers (scheme, value): round 2', () => {
  const testDatabase = useTestDatabase();

  async function createLegislator(sourceId: string): Promise<string> {
    return singleRow(
      await testDatabase.db
        .insert(legislators)
        .values({
          level: 'federal',
          source: 'congress_gov',
          sourceId,
          slug: `member-${sourceId.toLowerCase()}`,
          displayName: `Member ${sourceId}`,
        })
        .returning({ id: legislators.id }),
      'legislator',
    ).id;
  }

  function upsertOnSchemeValue(
    rows: ReadonlyArray<{ legislatorId: string; scheme: string; value: string }>,
    managedColumns: ReadonlyArray<'legislatorId'>,
  ) {
    return upsertByNaturalKey(testDatabase.db, legislatorIdentifiers, rows, {
      conflictTarget: [legislatorIdentifiers.scheme, legislatorIdentifiers.value],
      managedColumns,
    });
  }

  /** Stored row plus `xmin`, which changes whenever Postgres writes a new row version. */
  async function storedByValue(scheme: string, value: string) {
    return singleRow(
      await testDatabase.db
        .select({ ...getTableColumns(legislatorIdentifiers), xmin: sql<string>`xmin::text` })
        .from(legislatorIdentifiers)
        .where(
          and(eq(legislatorIdentifiers.scheme, scheme), eq(legislatorIdentifiers.value, value)),
        ),
      `identifier ${scheme}:${value}`,
    );
  }

  it('counts inserted/updated/unchanged on the (scheme, value) constraint and reassigns the owning legislator on conflict', async () => {
    const legislatorA = await createLegislator('A001');
    const legislatorB = await createLegislator('B002');

    expect(
      await upsertOnSchemeValue(
        [{ legislatorId: legislatorA, scheme: 'bioguide', value: 'X000001' }],
        ['legislatorId'],
      ),
    ).toEqual({ inserted: 1, updated: 0, unchanged: 0, restored: 0 });

    expect(
      await upsertOnSchemeValue(
        [{ legislatorId: legislatorA, scheme: 'bioguide', value: 'X000001' }],
        ['legislatorId'],
      ),
    ).toEqual({ inserted: 0, updated: 0, unchanged: 1, restored: 0 });

    const before = await storedByValue('bioguide', 'X000001');
    // The same (scheme, value) pair now resolves to a different legislator (a crosswalk correction).
    expect(
      await upsertOnSchemeValue(
        [{ legislatorId: legislatorB, scheme: 'bioguide', value: 'X000001' }],
        ['legislatorId'],
      ),
    ).toEqual({ inserted: 0, updated: 1, unchanged: 0, restored: 0 });
    const after = await storedByValue('bioguide', 'X000001');

    expect(before.legislatorId).toBe(legislatorA);
    expect(after.legislatorId).toBe(legislatorB);
    expect(after.xmin).not.toBe(before.xmin);
  });

  it('honours managedColumns: [] as insert-only, leaving the owning legislator untouched on conflict', async () => {
    const legislatorA = await createLegislator('A003');
    const legislatorB = await createLegislator('B004');
    await upsertOnSchemeValue([{ legislatorId: legislatorA, scheme: 'lis', value: 'S999' }], []);

    const result = await upsertOnSchemeValue(
      [{ legislatorId: legislatorB, scheme: 'lis', value: 'S999' }],
      [],
    );

    expect(result).toEqual({ inserted: 0, updated: 0, unchanged: 1, restored: 0 });
    const stored = await storedByValue('lis', 'S999');
    expect(stored.legislatorId).toBe(legislatorA);
  });

  it('lets two different legislators each own their own scheme/value pair independently', async () => {
    const legislatorA = await createLegislator('A005');
    const legislatorB = await createLegislator('B006');

    const result = await upsertByNaturalKey(
      testDatabase.db,
      legislatorIdentifiers,
      [
        { legislatorId: legislatorA, scheme: 'lis', value: 'S001' },
        { legislatorId: legislatorB, scheme: 'lis', value: 'S002' },
      ],
      {
        conflictTarget: [legislatorIdentifiers.scheme, legislatorIdentifiers.value],
        managedColumns: ['legislatorId'],
      },
    );

    expect(result).toEqual({ inserted: 2, updated: 0, unchanged: 0, restored: 0 });
    expect((await storedByValue('lis', 'S001')).legislatorId).toBe(legislatorA);
    expect((await storedByValue('lis', 'S002')).legislatorId).toBe(legislatorB);
  });
});
