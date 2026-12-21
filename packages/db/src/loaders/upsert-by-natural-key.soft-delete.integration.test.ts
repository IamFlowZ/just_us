/**
 * `upsertByNaturalKey` under design rule 6 (M1-10 design §3.8, §4.4, §4.5, §8.2): a removed row the
 * call touches is restored in place and counted `restored`. Covers `terms` (M1-04's recipe) and
 * `subscriber_districts` (M2's re-entered address). Every case runs inside `withDeletesForbidden`.
 */
import { and, eq, getTableColumns, sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import type { DatabaseExecutor } from '../client.js';
import { notRemoved } from '../removable-table.js';
import { legislativeSessions } from '../schema/legislation.js';
import { districts, legislators, type TermInsert, terms } from '../schema/people.js';
import { subscriberDistricts, subscribers } from '../schema/subscribers.js';
import { withDeletesForbidden } from '../testing/forbid-deletes.js';
import { createRecordingDatabase } from '../testing/recording-database.js';
import { singleRow } from '../testing/rows.js';
import { useTestDatabase } from '../testing/use-test-database.js';
import { withTransaction } from '../with-transaction.js';
import { markRowsRemoved } from './mark-rows-removed.js';
import { upsertByNaturalKey } from './upsert-by-natural-key.js';

/** The tables these tests write; a DELETE on either fails the test. */
const SOFT_DELETED_TABLES = ['terms', 'subscriber_districts'];
/** The term columns a mapped term carries, owned on conflict. */
const TERM_MANAGED_COLUMNS = ['chamber', 'party', 'endOn', 'sourceRef'] as const;
/** A member's terms from one Congress, as M1-04 scopes them. */
const CONGRESS_SOURCE_REF = 'congress:119';

describe('upsertByNaturalKey: soft deletes (design rule 6)', () => {
  const testDatabase = useTestDatabase();

  function forbidDeletes<T>(run: () => Promise<T>): Promise<T> {
    return withDeletesForbidden(testDatabase.pool, SOFT_DELETED_TABLES, run);
  }

  async function createLegislator(): Promise<string> {
    return singleRow(
      await testDatabase.db
        .insert(legislators)
        .values({
          level: 'federal',
          source: 'congress_gov',
          sourceId: 'C001',
          slug: 'member-c001',
          displayName: 'Member C001',
        })
        .returning({ id: legislators.id }),
      'legislator',
    ).id;
  }

  /** Indiana congressional districts 1..count, returned in number order. */
  async function createDistricts(count: number): Promise<ReadonlyArray<string>> {
    const numbers = Array.from({ length: count }, (_, index) => index + 1);
    const inserted = await testDatabase.db
      .insert(districts)
      .values(
        numbers.map((number) => ({
          level: 'federal' as const,
          chamber: 'house' as const,
          state: 'IN',
          number,
          code: `IN-CD-${String(number).padStart(2, '0')}`,
          name: `Indiana's congressional district ${number}`,
        })),
      )
      .returning({ id: districts.id, number: districts.number });
    return inserted
      .toSorted((left, right) => (left.number ?? 0) - (right.number ?? 0))
      .map((row) => row.id);
  }

  function districtAt(districtIds: ReadonlyArray<string>, index: number): string {
    const districtId = districtIds[index];
    if (districtId === undefined) {
      throw new Error(`no district at ${index}`);
    }
    return districtId;
  }

  function term(legislatorId: string, districtId: string, startOn: string): TermInsert {
    return {
      legislatorId,
      districtId,
      startOn,
      chamber: 'house',
      party: 'Democratic',
      endOn: null,
      sourceRef: CONGRESS_SOURCE_REF,
    };
  }

  function upsertTerms(
    executor: DatabaseExecutor,
    rows: ReadonlyArray<TermInsert>,
    maxRowsPerStatement?: number,
  ) {
    return upsertByNaturalKey(executor, terms, rows, {
      conflictTarget: [terms.legislatorId, terms.districtId, terms.startOn],
      managedColumns: TERM_MANAGED_COLUMNS,
      ...(maxRowsPerStatement === undefined ? {} : { maxRowsPerStatement }),
    });
  }

  /** M1-04's recipe, step 2: the member's congress:119 terms whose id is not kept. */
  function markUnmatchedTerms(
    executor: DatabaseExecutor,
    legislatorId: string,
    keepTermIds: ReadonlyArray<string>,
  ) {
    return markRowsRemoved(executor, {
      table: terms,
      scope: [
        { column: terms.legislatorId, value: legislatorId },
        { column: terms.sourceRef, value: CONGRESS_SOURCE_REF },
      ],
      keyColumn: terms.id,
      keepKeys: keepTermIds,
    });
  }

  async function storedTerms() {
    return testDatabase.db
      .select({ ...getTableColumns(terms), xmin: sql<string>`xmin::text` })
      .from(terms)
      .orderBy(terms.startOn, terms.districtId);
  }

  it('1. a term marked removed and upserted again is restored with the same id and counted restored', async () => {
    const legislatorId = await createLegislator();
    const districtIds = await createDistricts(1);
    const districtId = districtAt(districtIds, 0);
    const { db } = testDatabase;
    await forbidDeletes(async () => {
      await upsertTerms(db, [term(legislatorId, districtId, '2025-01-03')]);
      await markUnmatchedTerms(db, legislatorId, []);
    });
    const removed = singleRow(await storedTerms(), 'removed term');
    expect(removed.removedAt).toBeInstanceOf(Date);

    const counts = await forbidDeletes(() =>
      upsertTerms(db, [term(legislatorId, districtId, '2025-01-03')]),
    );

    expect(counts).toEqual({ inserted: 0, updated: 0, unchanged: 0, restored: 1 });
    const restored = singleRow(await storedTerms(), 'restored term');
    expect(restored.id).toBe(removed.id);
    expect(restored.removedAt).toBeNull();
    expect(restored.xmin).not.toBe(removed.xmin);
    // Restored once: the next identical run writes nothing.
    expect(
      await forbidDeletes(() => upsertTerms(db, [term(legislatorId, districtId, '2025-01-03')])),
    ).toEqual({
      inserted: 0,
      updated: 0,
      unchanged: 1,
      restored: 0,
    });
  });

  it('1b. reads the removed keys chunk by chunk: restored, updated, inserted, and unchanged rows across chunks', async () => {
    const legislatorId = await createLegislator();
    const districtIds = await createDistricts(4);
    const { db } = testDatabase;
    const termIn = (index: number) =>
      term(legislatorId, districtAt(districtIds, index), '2025-01-03');
    await forbidDeletes(async () => {
      await upsertTerms(db, [termIn(0), termIn(1), termIn(2)]);
      const kept = (await storedTerms()).filter(
        (row) => row.districtId === districtAt(districtIds, 1),
      );
      await markUnmatchedTerms(
        db,
        legislatorId,
        kept.map((row) => row.id),
      );
    });
    const idsBefore = new Map((await storedTerms()).map((row) => [row.districtId, row.id]));

    const counts = await forbidDeletes(() =>
      upsertTerms(db, [termIn(3), termIn(2), { ...termIn(1), party: 'Independent' }, termIn(0)], 1),
    );

    expect(counts).toEqual({ inserted: 1, updated: 1, unchanged: 0, restored: 2 });
    const stored = await storedTerms();
    expect(stored.every((row) => row.removedAt === null)).toBe(true);
    for (const [districtId, id] of idsBefore) {
      expect(stored.find((row) => row.districtId === districtId)?.id).toBe(id);
    }
  });

  it("2. M2's recipe: a re-entered address keeps exactly four live districts, removed ones come back restored, and the row count only grows", async () => {
    const districtIds = await createDistricts(5);
    const subscriberId = singleRow(
      await testDatabase.db
        .insert(subscribers)
        .values({ email: 'reader@example.org', unsubscribeToken: 'token-1' })
        .returning({ id: subscribers.id }),
      'subscriber',
    ).id;
    const [first, second, third, fourth, fifth] = [
      districtAt(districtIds, 0),
      districtAt(districtIds, 1),
      districtAt(districtIds, 2),
      districtAt(districtIds, 3),
      districtAt(districtIds, 4),
    ] as const;
    const enterAddress = (resolvedDistrictIds: ReadonlyArray<string>) =>
      forbidDeletes(() =>
        withTransaction(testDatabase.db, async (transaction) => {
          const { removedKeys } = await markRowsRemoved(transaction, {
            table: subscriberDistricts,
            scope: [{ column: subscriberDistricts.subscriberId, value: subscriberId }],
            keyColumn: subscriberDistricts.districtId,
            keepKeys: resolvedDistrictIds,
          });
          const counts = await upsertByNaturalKey(
            transaction,
            subscriberDistricts,
            resolvedDistrictIds.map((districtId) => ({ subscriberId, districtId })),
            {
              conflictTarget: [subscriberDistricts.subscriberId, subscriberDistricts.districtId],
              managedColumns: [],
            },
          );
          return { removedKeys, counts };
        }),
      );
    const liveDistrictIds = async (): Promise<ReadonlyArray<string>> =>
      (
        await testDatabase.db
          .select({ districtId: subscriberDistricts.districtId })
          .from(subscriberDistricts)
          .where(
            and(
              eq(subscriberDistricts.subscriberId, subscriberId),
              notRemoved(subscriberDistricts),
            ),
          )
      )
        .map((row) => row.districtId)
        .toSorted();
    const rowCount = async (): Promise<number> =>
      (
        await testDatabase.db
          .select({ districtId: subscriberDistricts.districtId })
          .from(subscriberDistricts)
      ).length;

    const signUp = await enterAddress([first, second, third, fourth]);
    expect(signUp.counts).toEqual({ inserted: 4, updated: 0, unchanged: 0, restored: 0 });
    expect(signUp.removedKeys).toEqual([]);
    expect(await liveDistrictIds()).toEqual([first, second, third, fourth].toSorted());
    expect(await rowCount()).toBe(4);

    const moved = await enterAddress([first, second, third, fifth]);
    expect(moved.counts).toEqual({ inserted: 1, updated: 0, unchanged: 3, restored: 0 });
    expect(moved.removedKeys).toEqual([fourth]);
    expect(await liveDistrictIds()).toEqual([first, second, third, fifth].toSorted());
    expect(await rowCount()).toBe(5);

    const movedBack = await enterAddress([first, second, third, fourth]);
    expect(movedBack.counts).toEqual({ inserted: 0, updated: 0, unchanged: 3, restored: 1 });
    expect(movedBack.removedKeys).toEqual([fifth]);
    expect(await liveDistrictIds()).toEqual([first, second, third, fourth].toSorted());
    expect(await rowCount()).toBe(5);
  });

  it('3. a table that is not removable reports restored: 0 and runs no pre-read', async () => {
    const recording = createRecordingDatabase(testDatabase.pool);
    const session = (identifier: string, name: string) => ({
      level: 'state' as const,
      identifier,
      name,
    });
    const upsertSessions = (rows: ReadonlyArray<ReturnType<typeof session>>) =>
      upsertByNaturalKey(recording.db, legislativeSessions, rows, {
        conflictTarget: [legislativeSessions.level, legislativeSessions.identifier],
        managedColumns: ['name'],
      });

    const first = await upsertSessions([session('2025', 'First'), session('2026', 'Second')]);
    const second = await upsertSessions([
      session('2025', 'First'),
      session('2026', 'Second (renamed)'),
      session('2027', 'Third'),
    ]);

    expect(first).toEqual({ inserted: 2, updated: 0, unchanged: 0, restored: 0 });
    expect(second).toEqual({ inserted: 1, updated: 1, unchanged: 1, restored: 0 });
    expect(recording.statements().filter((text) => /^select/i.test(text))).toEqual([]);

    // The same calls on terms, a removable table, run one pre-read per chunk.
    const legislatorId = await createLegislator();
    const districtIds = await createDistricts(2);
    const termRecording = createRecordingDatabase(testDatabase.pool);
    await upsertTerms(
      termRecording.db,
      [0, 1].map((index) => term(legislatorId, districtAt(districtIds, index), '2025-01-03')),
      1,
    );
    expect(termRecording.statements().filter((text) => /^select/i.test(text))).toHaveLength(2);
  });
});
