import { count, eq, sql, TransactionRollbackError } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { DuplicateKeyInBatchError, InvalidLoaderArgumentError } from '../errors.js';
import { type BillInsert, bills, legislativeSessions } from '../schema/legislation.js';
import { ingestRuns } from '../schema/operations.js';
import { type LegislatorInsert, legislators } from '../schema/people.js';
import { singleRow } from '../testing/rows.js';
import { useTestDatabase } from '../testing/use-test-database.js';
import { withTransaction } from '../with-transaction.js';
import { type ManagedColumnKey, managedColumnsFromPayload } from './managed-columns.js';
import { type SourceKeyFields, upsertBySourceKey } from './upsert-by-source-key.js';

/** The columns every row built by `legislatorRow` carries, owned on conflict. */
const LEGISLATOR_MANAGED_COLUMNS = ['level', 'slug', 'displayName'] as const;

function legislatorRow(
  sourceId: string,
  overrides: Partial<LegislatorInsert> = {},
): LegislatorInsert & SourceKeyFields {
  return {
    level: 'federal',
    source: 'congress_gov',
    sourceId,
    slug: `member-${sourceId.toLowerCase()}`,
    displayName: `Member ${sourceId}`,
    ...overrides,
  };
}

describe('upsertBySourceKey', () => {
  const testDatabase = useTestDatabase();
  const managed = { managedColumns: LEGISLATOR_MANAGED_COLUMNS };

  async function countLegislators(): Promise<number> {
    const [row] = await testDatabase.db.select({ value: count() }).from(legislators);
    return row?.value ?? 0;
  }

  async function storedLegislator(sourceId: string): Promise<typeof legislators.$inferSelect> {
    return singleRow(
      await testDatabase.db.select().from(legislators).where(eq(legislators.sourceId, sourceId)),
      `legislator ${sourceId}`,
    );
  }

  /** The row's xmin: it changes whenever Postgres writes a new row version. */
  async function legislatorRowVersion(sourceId: string): Promise<string> {
    return singleRow(
      await testDatabase.db
        .select({ xmin: sql<string>`xmin::text` })
        .from(legislators)
        .where(eq(legislators.sourceId, sourceId)),
      `legislator ${sourceId}`,
    ).xmin;
  }

  async function createSession(): Promise<string> {
    return singleRow(
      await testDatabase.db
        .insert(legislativeSessions)
        .values({ level: 'state', identifier: '2026', name: '2026 Regular Session' })
        .returning({ id: legislativeSessions.id }),
      'session',
    ).id;
  }

  it('inserts new rows and returns ids in input order', async () => {
    const rows = [legislatorRow('B001'), legislatorRow('A002'), legislatorRow('C003')];
    const result = await upsertBySourceKey(testDatabase.db, legislators, rows, managed);

    expect(result.map((row) => row.sourceId)).toEqual(['B001', 'A002', 'C003']);
    expect(result.every((row) => row.outcome === 'inserted')).toBe(true);
    expect(new Set(result.map((row) => row.id)).size).toBe(3);
    expect(await countLegislators()).toBe(3);
  });

  it('is idempotent: a second identical run keeps row count and ids', async () => {
    const rows = [legislatorRow('B001'), legislatorRow('A002')];
    const first = await upsertBySourceKey(testDatabase.db, legislators, rows, managed);
    const second = await upsertBySourceKey(testDatabase.db, legislators, rows, managed);

    expect(second.map((row) => row.id)).toEqual(first.map((row) => row.id));
    expect(second.every((row) => row.outcome === 'unchanged')).toBe(true);
    expect(await countLegislators()).toBe(2);
  });

  it('updates changed columns in place, bumps updated_at, and preserves id and created_at', async () => {
    const [inserted] = await upsertBySourceKey(
      testDatabase.db,
      legislators,
      [legislatorRow('B001', { party: 'Republican' })],
      { managedColumns: [...LEGISLATOR_MANAGED_COLUMNS, 'party'] },
    );
    const before = await storedLegislator('B001');
    const versionBefore = await legislatorRowVersion('B001');

    const [updated] = await upsertBySourceKey(
      testDatabase.db,
      legislators,
      [legislatorRow('B001', { party: 'Independent', isActive: true })],
      { managedColumns: [...LEGISLATOR_MANAGED_COLUMNS, 'party', 'isActive'] },
    );
    const after = await storedLegislator('B001');

    expect(updated?.id).toBe(inserted?.id);
    expect(updated?.outcome).toBe('updated');
    expect(after.id).toBe(before.id);
    expect(after.party).toBe('Independent');
    expect(after.isActive).toBe(true);
    expect(after.createdAt.getTime()).toBe(before.createdAt.getTime());
    // The row version, not updated_at ordering: the server's now() can step backwards on a VM
    // clock (88 ms observed) or repeat within a millisecond.
    expect(await legislatorRowVersion('B001')).not.toBe(versionBefore);
  });

  it('rejects a batch that repeats a source key before writing anything', async () => {
    await expect(
      upsertBySourceKey(
        testDatabase.db,
        legislators,
        [
          legislatorRow('B001'),
          legislatorRow('A002'),
          legislatorRow('B001', { slug: 'other-slug' }),
        ],
        managed,
      ),
    ).rejects.toThrow(DuplicateKeyInBatchError);
    expect(await countLegislators()).toBe(0);
  });

  it('names duplicate keys as source:source_id in a message ingest_runs.error can store', async () => {
    const failure: unknown = await upsertBySourceKey(
      testDatabase.db,
      legislators,
      [legislatorRow('B001'), legislatorRow('B001', { slug: 'other-slug' })],
      managed,
    ).catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(DuplicateKeyInBatchError);
    const { message, duplicateKeys } = failure as DuplicateKeyInBatchError;
    expect(duplicateKeys).toEqual(['congress_gov:B001']);
    expect(message).toContain('congress_gov:B001');
    expect(message).not.toContain('\u0000');
    const stored = singleRow(
      await testDatabase.db
        .insert(ingestRuns)
        .values({ source: 'congress_gov', scope: 'federal:members:119', error: message })
        .returning({ error: ingestRuns.error }),
      'ingest run',
    );
    expect(stored.error).toBe(message);
  });

  it('returns an empty result for an empty batch', async () => {
    await expect(upsertBySourceKey(testDatabase.db, legislators, [], managed)).resolves.toEqual([]);
  });

  it('chunks large batches without losing order or idempotency', async () => {
    const rows = Array.from({ length: 5 }, (_, index) => legislatorRow(`M${index}`));
    const options = { ...managed, maxRowsPerStatement: 2 };
    const first = await upsertBySourceKey(testDatabase.db, legislators, rows, options);
    const second = await upsertBySourceKey(testDatabase.db, legislators, rows, options);

    expect(first.map((row) => row.sourceId)).toEqual(['M0', 'M1', 'M2', 'M3', 'M4']);
    expect(second.map((row) => row.id)).toEqual(first.map((row) => row.id));
    expect(await countLegislators()).toBe(5);
  });

  it('returns rows in input order across chunks although it writes them in key order', async () => {
    const options = { ...managed, maxRowsPerStatement: 2 };
    const firstOrder = ['M3', 'M0', 'M4', 'M1', 'M2'];
    const secondOrder = ['M2', 'M4', 'M0', 'M3', 'M1'];
    const first = await upsertBySourceKey(
      testDatabase.db,
      legislators,
      firstOrder.map((sourceId) => legislatorRow(sourceId)),
      options,
    );
    // Another order, with one row renamed, so each result must be matched to its own row.
    const second = await upsertBySourceKey(
      testDatabase.db,
      legislators,
      secondOrder.map((sourceId) =>
        legislatorRow(sourceId, sourceId === 'M4' ? { displayName: 'Renamed' } : {}),
      ),
      options,
    );

    expect(first.map((row) => row.sourceId)).toEqual(firstOrder);
    expect(second.map((row) => row.sourceId)).toEqual(secondOrder);
    expect(second.map((row) => row.outcome)).toEqual([
      'unchanged',
      'updated',
      'unchanged',
      'unchanged',
      'unchanged',
    ]);
    const idsBySourceId = new Map(first.map((row) => [row.sourceId, row.id]));
    expect(second.map((row) => row.id)).toEqual(
      secondOrder.map((sourceId) => idsBySourceId.get(sourceId)),
    );
    expect((await storedLegislator('M4')).displayName).toBe('Renamed');
  });

  it('participates in the caller transaction', async () => {
    await expect(
      withTransaction(testDatabase.db, async (transaction) => {
        await upsertBySourceKey(transaction, legislators, [legislatorRow('B001')], managed);
        transaction.rollback();
      }),
    ).rejects.toThrow(TransactionRollbackError);
    expect(await countLegislators()).toBe(0);
  });

  it('works for any source-keyed table, e.g. bills', async () => {
    const sessionId = await createSession();
    const billRows: ReadonlyArray<BillInsert & SourceKeyFields> = [
      {
        level: 'state',
        source: 'openstates',
        sourceId: 'ocd-bill/1',
        sessionId,
        chamber: 'house',
        billType: 'hb',
        number: 1001,
        identifier: 'HB 1001',
        slug: 'hb-1001-2026',
        title: 'Budget',
        subjects: ['Appropriations'],
      },
    ];
    const billOptions = { managedColumns: ['title', 'subjects'] } as const;
    const first = await upsertBySourceKey(testDatabase.db, bills, billRows, billOptions);
    const second = await upsertBySourceKey(testDatabase.db, bills, billRows, billOptions);

    expect(first[0]?.outcome).toBe('inserted');
    expect(second[0]?.outcome).toBe('unchanged');
    expect(second[0]?.id).toBe(first[0]?.id);
    const stored = singleRow(await testDatabase.db.select().from(bills), 'bill');
    expect(stored.subjects).toEqual(['Appropriations']);
  });

  describe('outcomes: inserted, updated, unchanged', () => {
    /** The row's current version: xmin changes whenever Postgres writes a new row version. */
    async function rowVersion(sourceId: string): Promise<{ xmin: string; updatedAt: Date }> {
      return singleRow(
        await testDatabase.db
          .select({ xmin: sql<string>`xmin::text`, updatedAt: legislators.updatedAt })
          .from(legislators)
          .where(eq(legislators.sourceId, sourceId)),
        `legislator ${sourceId}`,
      );
    }

    it('reports each row as inserted, updated, or unchanged, in input order', async () => {
      const first = await upsertBySourceKey(
        testDatabase.db,
        legislators,
        [legislatorRow('A001'), legislatorRow('B002')],
        managed,
      );

      const second = await upsertBySourceKey(
        testDatabase.db,
        legislators,
        [
          legislatorRow('B002', { displayName: 'Member B002, renamed' }),
          legislatorRow('C003'),
          legislatorRow('A001'),
        ],
        managed,
      );

      expect(second.map(({ sourceId, outcome }) => [sourceId, outcome])).toEqual([
        ['B002', 'updated'],
        ['C003', 'inserted'],
        ['A001', 'unchanged'],
      ]);
      expect(second[0]?.id).toBe(first[1]?.id);
      expect(second[2]?.id).toBe(first[0]?.id);
      expect(await countLegislators()).toBe(3);
    });

    it('writes nothing for an unchanged row: same row version, same updated_at', async () => {
      await upsertBySourceKey(testDatabase.db, legislators, [legislatorRow('A001')], managed);
      const before = await rowVersion('A001');
      await new Promise((resolve) => setTimeout(resolve, 5));

      const [again] = await upsertBySourceKey(
        testDatabase.db,
        legislators,
        [legislatorRow('A001')],
        managed,
      );

      expect(again?.outcome).toBe('unchanged');
      expect(await rowVersion('A001')).toEqual(before);
    });

    it('ignores a difference in a column the call does not manage', async () => {
      await upsertBySourceKey(
        testDatabase.db,
        legislators,
        [legislatorRow('A001', { party: 'Republican' })],
        managed,
      );
      const before = await rowVersion('A001');

      const [again] = await upsertBySourceKey(
        testDatabase.db,
        legislators,
        [legislatorRow('A001', { party: 'Democratic' })],
        managed,
      );

      expect(again?.outcome).toBe('unchanged');
      expect((await storedLegislator('A001')).party).toBe('Republican');
      expect(await rowVersion('A001')).toEqual(before);
    });

    it('bumps updated_at when a managed column changes', async () => {
      await upsertBySourceKey(testDatabase.db, legislators, [legislatorRow('A001')], managed);
      const before = await rowVersion('A001');

      await upsertBySourceKey(
        testDatabase.db,
        legislators,
        [legislatorRow('A001', { displayName: 'Member A001, renamed' })],
        managed,
      );

      const after = await rowVersion('A001');
      // A new row version, which the loader always stamps with updated_at = now(); ordering the
      // timestamps would flake when the server's clock steps backwards.
      expect(after.xmin).not.toBe(before.xmin);
    });

    it('resolves unchanged rows chunk by chunk', async () => {
      const original = Array.from({ length: 5 }, (_, index) => legislatorRow(`M${index}`));
      const first = await upsertBySourceKey(testDatabase.db, legislators, original, {
        ...managed,
        maxRowsPerStatement: 2,
      });
      const mixed = [
        original[0],
        legislatorRow('M1', { displayName: 'changed' }),
        original[2],
        legislatorRow('M5'),
        original[4],
        original[3],
      ].filter((row) => row !== undefined);

      const second = await upsertBySourceKey(testDatabase.db, legislators, mixed, {
        ...managed,
        maxRowsPerStatement: 2,
      });

      expect(second.map(({ sourceId, outcome }) => `${sourceId}:${outcome}`)).toEqual([
        'M0:unchanged',
        'M1:updated',
        'M2:unchanged',
        'M5:inserted',
        'M4:unchanged',
        'M3:unchanged',
      ]);
      const firstIds = new Map(first.map((row) => [row.sourceId, row.id]));
      for (const row of second.filter(({ sourceId }) => sourceId !== 'M5')) {
        expect(row.id).toBe(firstIds.get(row.sourceId));
      }
    });

    it('is insert-only when managedColumns names nothing but the natural key', async () => {
      const [inserted] = await upsertBySourceKey(
        testDatabase.db,
        legislators,
        [legislatorRow('A001')],
        { managedColumns: [] },
      );
      const before = await rowVersion('A001');

      const [again] = await upsertBySourceKey(
        testDatabase.db,
        legislators,
        [legislatorRow('A001', { displayName: 'Would overwrite' })],
        { managedColumns: ['source', 'sourceId'] },
      );

      expect(inserted?.outcome).toBe('inserted');
      expect(again).toMatchObject({ id: inserted?.id, outcome: 'unchanged' });
      expect((await storedLegislator('A001')).displayName).toBe('Member A001');
      expect(await rowVersion('A001')).toEqual(before);
    });

    it('reports outcomes correctly inside a caller transaction (a savepoint)', async () => {
      const outcomes = await withTransaction(testDatabase.db, async (transaction) => {
        const first = await upsertBySourceKey(
          transaction,
          legislators,
          [legislatorRow('A001'), legislatorRow('B002')],
          managed,
        );
        const second = await upsertBySourceKey(
          transaction,
          legislators,
          [legislatorRow('A001', { displayName: 'renamed' }), legislatorRow('B002')],
          managed,
        );
        return [...first, ...second].map(({ sourceId, outcome }) => `${sourceId}:${outcome}`);
      });

      expect(outcomes).toEqual([
        'A001:inserted',
        'B002:inserted',
        'A001:updated',
        'B002:unchanged',
      ]);
    });
  });

  describe('managed columns: omitted = untouched', () => {
    it('keeps columns a later payload does not carry, and updates the ones it does', async () => {
      const sourceUpdatedAt = new Date('2026-09-01T12:00:00.000Z');
      const [first] = await upsertBySourceKey(
        testDatabase.db,
        legislators,
        [
          legislatorRow('B001', {
            email: 'b001@example.org',
            party: 'Republican',
            isActive: true,
            sourceUpdatedAt,
          }),
        ],
        {
          managedColumns: [
            ...LEGISLATOR_MANAGED_COLUMNS,
            'email',
            'party',
            'isActive',
            'sourceUpdatedAt',
          ],
        },
      );
      // A list endpoint knows the name but not the email, party, activity, or update time.
      const listPayload = legislatorRow('B001', { displayName: 'Member B001, renamed' });

      const [second] = await upsertBySourceKey(testDatabase.db, legislators, [listPayload], {
        managedColumns: managedColumnsFromPayload(listPayload),
      });

      const stored = await storedLegislator('B001');
      expect(second?.id).toBe(first?.id);
      expect(stored.displayName).toBe('Member B001, renamed');
      expect(stored.email).toBe('b001@example.org');
      expect(stored.party).toBe('Republican');
      expect(stored.isActive).toBe(true);
      expect(stored.sourceUpdatedAt).toEqual(sourceUpdatedAt);
    });

    it('clears a managed column the payload explicitly sets to null', async () => {
      await upsertBySourceKey(
        testDatabase.db,
        legislators,
        [legislatorRow('B001', { email: 'b001@example.org', party: 'Republican' })],
        { managedColumns: [...LEGISLATOR_MANAGED_COLUMNS, 'email', 'party'] },
      );

      await upsertBySourceKey(
        testDatabase.db,
        legislators,
        [legislatorRow('B001', { email: null })],
        { managedColumns: [...LEGISLATOR_MANAGED_COLUMNS, 'email'] },
      );

      const stored = await storedLegislator('B001');
      expect(stored.email).toBeNull();
      expect(stored.party).toBe('Republican');
    });

    it('does not erase hydrated bill columns when a list payload re-upserts the bill', async () => {
      const sessionId = await createSession();
      const identity = {
        level: 'state',
        source: 'openstates',
        sourceId: 'ocd-bill/1',
        sessionId,
        chamber: 'house',
        billType: 'hb',
        number: 1001,
        identifier: 'HB 1001',
        slug: 'hb-1001-2026',
      } as const satisfies Partial<BillInsert & SourceKeyFields>;
      const detailFetchedAt = new Date('2026-09-02T08:30:00.000Z');
      const detailPayload: BillInsert & SourceKeyFields = {
        ...identity,
        title: 'State budget',
        officialTitle: 'A BILL FOR AN ACT concerning appropriations.',
        significance: 90,
        significanceSource: 'rule',
        detailFetchedAt,
      };
      await upsertBySourceKey(testDatabase.db, bills, [detailPayload], {
        managedColumns: managedColumnsFromPayload(detailPayload),
      });
      const listPayload: BillInsert & SourceKeyFields = {
        ...identity,
        title: 'State budget (amended)',
        latestActionOn: '2026-02-20',
        latestActionText: 'Signed by the Governor',
        sourceUpdatedAt: new Date('2026-09-03T00:00:00.000Z'),
      };

      await upsertBySourceKey(testDatabase.db, bills, [listPayload], {
        managedColumns: managedColumnsFromPayload(listPayload, ['slug']),
      });

      const stored = singleRow(await testDatabase.db.select().from(bills), 'bill');
      expect(stored).toMatchObject({
        title: 'State budget (amended)',
        latestActionOn: '2026-02-20',
        latestActionText: 'Signed by the Governor',
        officialTitle: 'A BILL FOR AN ACT concerning appropriations.',
        significance: 90,
        significanceSource: 'rule',
        detailFetchedAt,
      });
    });

    it('rejects a row with no value for a managed column before writing anything', async () => {
      await expect(
        upsertBySourceKey(
          testDatabase.db,
          legislators,
          [legislatorRow('B001', { email: 'b001@example.org' }), legislatorRow('A002')],
          { managedColumns: [...LEGISLATOR_MANAGED_COLUMNS, 'email'] },
        ),
      ).rejects.toThrow(/Row 1 for "legislators" has no value for managed column "email"/);
      expect(await countLegislators()).toBe(0);
    });

    it('validates managedColumns even for an empty batch', async () => {
      // The type forbids loader-owned keys; a list built at runtime could still carry one.
      const ownedKey = ['updatedAt'] as unknown as ReadonlyArray<
        ManagedColumnKey<typeof legislators>
      >;
      await expect(
        upsertBySourceKey(testDatabase.db, legislators, [], { managedColumns: ownedKey }),
      ).rejects.toThrow(InvalidLoaderArgumentError);
    });
  });
});
