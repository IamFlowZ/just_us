/**
 * M1-10 acceptance (independent of the implementer's tests): `upsertByNaturalKey`'s soft-delete
 * contract on `terms` and `subscriber_districts` (docs/design/M1-10-soft-deletes.md §3.8, §4.4, and
 * the M2 recipe worked through in §4.5), plus the attack-list item "restore labels at natural-key
 * chunk boundaries": a batch larger than `maxRowsPerStatement` whose restored rows land in different
 * statements. Also checks a non-removable natural-key table (`legislative_sessions`) always counts
 * zero `restored`.
 */
import { and, eq, getTableColumns, sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { legislativeSessions } from '../schema/legislation.js';
import { districts, legislators, type TermInsert, terms } from '../schema/people.js';
import { subscriberDistricts, subscribers } from '../schema/subscribers.js';
import { withDeletesForbidden } from '../testing/forbid-deletes.js';
import { expectConstraintViolation } from '../testing/postgres-errors.js';
import { singleRow } from '../testing/rows.js';
import { useTestDatabase } from '../testing/use-test-database.js';
import { markRowsRemoved } from './mark-rows-removed.js';
import { upsertByNaturalKey } from './upsert-by-natural-key.js';

const TERM_CONFLICT_TARGET = [terms.legislatorId, terms.districtId, terms.startOn] as const;
const TERM_MANAGED_COLUMNS = ['chamber', 'party', 'endOn', 'sourceRef'] as const;

describe('upsertByNaturalKey: soft-delete contract (design §3.8, §4.4, §4.5)', () => {
  const testDatabase = useTestDatabase();

  async function createLegislator(slug: string): Promise<string> {
    return singleRow(
      await testDatabase.db
        .insert(legislators)
        .values({
          level: 'federal',
          source: 'congress_gov',
          sourceId: slug,
          slug,
          displayName: slug,
        })
        .returning({ id: legislators.id }),
      'legislator',
    ).id;
  }

  /** `districts_seat_unique` needs a distinct `number` per row (nulls are not distinct there). */
  async function createDistrict(code: string, number: number): Promise<string> {
    return singleRow(
      await testDatabase.db
        .insert(districts)
        .values({ level: 'federal', chamber: 'house', state: 'IN', number, code, name: code })
        .returning({ id: districts.id }),
      'district',
    ).id;
  }

  async function createSubscriber(email: string): Promise<string> {
    return singleRow(
      await testDatabase.db
        .insert(subscribers)
        .values({ email, unsubscribeToken: `token-${email}` })
        .returning({ id: subscribers.id }),
      'subscriber',
    ).id;
  }

  function term(legislatorId: string, districtId: string, startOn: string): TermInsert {
    return {
      legislatorId,
      districtId,
      chamber: 'house',
      startOn,
      party: 'Independent',
      endOn: null,
      sourceRef: 'congress:119',
    };
  }

  function upsertTerms(rows: ReadonlyArray<TermInsert>, maxRowsPerStatement?: number) {
    return upsertByNaturalKey(testDatabase.db, terms, rows, {
      conflictTarget: TERM_CONFLICT_TARGET,
      managedColumns: TERM_MANAGED_COLUMNS,
      ...(maxRowsPerStatement === undefined ? {} : { maxRowsPerStatement }),
    });
  }

  async function storedTerm(legislatorId: string, districtId: string) {
    return singleRow(
      await testDatabase.db
        .select({ ...getTableColumns(terms), xmin: sql<string>`xmin::text` })
        .from(terms)
        .where(and(eq(terms.legislatorId, legislatorId), eq(terms.districtId, districtId))),
      'term',
    );
  }

  describe('terms', () => {
    it('restores a removed term in place with the same id, counted restored: 1', async () => {
      const legislatorId = await createLegislator('rep-a');
      const districtId = await createDistrict('IN-CD-01', 1);
      const first = await upsertTerms([term(legislatorId, districtId, '2025-01-03')]);
      expect(first).toEqual({ inserted: 1, updated: 0, unchanged: 0, restored: 0 });
      const before = await storedTerm(legislatorId, districtId);
      await markRowsRemoved(testDatabase.db, {
        table: terms,
        scope: [{ column: terms.legislatorId, value: legislatorId }],
        keyColumn: terms.id,
        keepKeys: [],
      });

      const second = await upsertTerms([term(legislatorId, districtId, '2025-01-03')]);

      expect(second).toEqual({ inserted: 0, updated: 0, unchanged: 0, restored: 1 });
      const after = await storedTerm(legislatorId, districtId);
      expect(after.id).toBe(before.id);
      expect(after.removedAt).toBeNull();
    });

    it('restore labels land correctly at a natural-key chunk boundary (attack list)', async () => {
      // upsertByNaturalKey never marks a row removed on its own (only markRowsRemoved does, per
      // design §4.5's recipe: mark first, then upsert); this reproduces that recipe's shape.
      const legislatorId = await createLegislator('rep-chunked');
      const districts6 = await Promise.all(
        Array.from({ length: 6 }, (_unused, index) =>
          createDistrict(`IN-CD-${index + 10}`, index + 10),
        ),
      );
      const rows = districts6.map((districtId) => term(legislatorId, districtId, '2025-01-03'));
      await upsertTerms(rows, 2); // three two-row chunks
      const idByDistrict = new Map(
        (
          await testDatabase.db
            .select({ districtId: terms.districtId, id: terms.id })
            .from(terms)
            .where(eq(terms.legislatorId, legislatorId))
        ).map((row) => [row.districtId, row.id]),
      );
      // Mark the terms under districts 0, 2, and 4 removed (one per future two-row chunk); keep 1, 3, 5.
      const removedIndexes = [0, 2, 4];
      const keptDistrictIds = districts6.filter((_id, index) => !removedIndexes.includes(index));
      const keepKeys = keptDistrictIds.map((districtId) => idByDistrict.get(districtId) as string);
      await markRowsRemoved(testDatabase.db, {
        table: terms,
        scope: [{ column: terms.legislatorId, value: legislatorId }],
        keyColumn: terms.id,
        keepKeys,
      });
      for (const index of removedIndexes) {
        const stored = await storedTerm(legislatorId, districts6[index] as string);
        expect(stored.removedAt).not.toBeNull();
      }

      // Restore all six in one call, chunked two at a time: each chunk mixes a restore with an
      // unchanged row, so the restore label must survive being computed per chunk, not globally.
      const counts = await upsertTerms(rows, 2);

      expect(counts).toEqual({ inserted: 0, updated: 0, unchanged: 3, restored: 3 });
      for (const districtId of districts6) {
        const stored = await storedTerm(legislatorId, districtId);
        expect(stored.removedAt).toBeNull();
        expect(stored.id).toBe(idByDistrict.get(districtId)); // ids are stable across the cycle
      }
    });

    it('restores in insert-only mode too (managedColumns: []), leaving other columns as stored', async () => {
      const legislatorId = await createLegislator('rep-insert-only');
      const districtId = await createDistrict('IN-CD-20', 20);
      await upsertTerms([{ ...term(legislatorId, districtId, '2025-01-03'), party: 'Republican' }]);
      await markRowsRemoved(testDatabase.db, {
        table: terms,
        scope: [{ column: terms.legislatorId, value: legislatorId }],
        keyColumn: terms.id,
        keepKeys: [],
      });

      const counts = await upsertByNaturalKey(
        testDatabase.db,
        terms,
        [{ ...term(legislatorId, districtId, '2025-01-03'), party: 'Democratic' }],
        { conflictTarget: TERM_CONFLICT_TARGET, managedColumns: [] },
      );

      expect(counts.restored).toBe(1);
      const stored = await storedTerm(legislatorId, districtId);
      expect(stored.removedAt).toBeNull();
      expect(stored.party).toBe('Republican'); // insert-only: the incoming value never applied
    });

    it('does not duplicate a row across remove/restore cycles: the natural key is a plain constraint', async () => {
      const legislatorId = await createLegislator('rep-unique');
      const districtId = await createDistrict('IN-CD-30', 30);
      await upsertTerms([term(legislatorId, districtId, '2025-01-03')]);
      await markRowsRemoved(testDatabase.db, {
        table: terms,
        scope: [{ column: terms.legislatorId, value: legislatorId }],
        keyColumn: terms.id,
        keepKeys: [],
      });
      await upsertTerms([term(legislatorId, districtId, '2025-01-03')]);

      const stored = await testDatabase.db
        .select()
        .from(terms)
        .where(and(eq(terms.legislatorId, legislatorId), eq(terms.districtId, districtId)));
      expect(stored).toHaveLength(1);
      await expectConstraintViolation(
        testDatabase.db.insert(terms).values(term(legislatorId, districtId, '2025-01-03')),
        'terms_legislator_id_district_id_start_on_unique',
      );
    });

    it('issues no DELETE across a remove/restore cycle', async () => {
      const legislatorId = await createLegislator('rep-no-delete');
      const districtId = await createDistrict('IN-CD-40', 40);
      await withDeletesForbidden(testDatabase.pool, ['terms'], async () => {
        await upsertTerms([term(legislatorId, districtId, '2025-01-03')]);
        await markRowsRemoved(testDatabase.db, {
          table: terms,
          scope: [{ column: terms.legislatorId, value: legislatorId }],
          keyColumn: terms.id,
          keepKeys: [],
        });
        await upsertTerms([term(legislatorId, districtId, '2025-01-03')]);
      });
      expect(await testDatabase.db.$count(terms)).toBe(1);
    });
  });

  describe('subscriber_districts: the M2 recipe (design §4.5) — exactly four live rows at every step', () => {
    it('re-entering an address that changes one district: 1 inserted, 3 unchanged, that one district removed', async () => {
      const subscriberId = await createSubscriber('voter@example.test');
      const originalDistricts = await Promise.all(
        ['IN-US-HOUSE', 'IN-US-SEN', 'IN-SD-01', 'IN-HD-01'].map((code, index) =>
          createDistrict(code, index + 100),
        ),
      );
      const [houseSeat, senateSeat, , stateHouse] = originalDistricts as [
        string,
        string,
        string,
        string,
      ];
      const upsertFourDistricts = (districtIds: ReadonlyArray<string>) =>
        upsertByNaturalKey(
          testDatabase.db,
          subscriberDistricts,
          districtIds.map((districtId) => ({ subscriberId, districtId })),
          {
            conflictTarget: [subscriberDistricts.subscriberId, subscriberDistricts.districtId],
            managedColumns: [],
          },
        );
      const markStale = (keepDistrictIds: ReadonlyArray<string>) =>
        markRowsRemoved(testDatabase.db, {
          table: subscriberDistricts,
          scope: [{ column: subscriberDistricts.subscriberId, value: subscriberId }],
          keyColumn: subscriberDistricts.districtId,
          keepKeys: keepDistrictIds,
        });

      await markStale([]); // no-op: nothing exists yet
      const firstCounts = await upsertFourDistricts(originalDistricts);
      expect(firstCounts).toEqual({ inserted: 4, updated: 0, unchanged: 0, restored: 0 });

      // The resident moves within the same state house district but a new state senate seat.
      const newStateSenate = await createDistrict('IN-SD-02', 200);
      const movedDistricts = [houseSeat, senateSeat, newStateSenate, stateHouse];
      await markStale(movedDistricts);
      const secondCounts = await upsertFourDistricts(movedDistricts);

      expect(secondCounts).toEqual({ inserted: 1, updated: 0, unchanged: 3, restored: 0 });
      const liveAfterMove = await testDatabase.db
        .select({ districtId: subscriberDistricts.districtId })
        .from(subscriberDistricts)
        .where(
          and(
            eq(subscriberDistricts.subscriberId, subscriberId),
            sql`${subscriberDistricts.removedAt} is null`,
          ),
        );
      expect(liveAfterMove).toHaveLength(4);
      expect(liveAfterMove.map((row) => row.districtId).toSorted()).toEqual(
        [...movedDistricts].toSorted(),
      );

      // The resident moves back: the old state senate seat is restored, never duplicated.
      await markStale(originalDistricts);
      const thirdCounts = await upsertFourDistricts(originalDistricts);

      expect(thirdCounts).toEqual({ inserted: 0, updated: 0, unchanged: 3, restored: 1 });
      const allRows = await testDatabase.db
        .select()
        .from(subscriberDistricts)
        .where(eq(subscriberDistricts.subscriberId, subscriberId));
      expect(allRows).toHaveLength(5); // 4 original + the one new district tried in between
      const liveNow = allRows.filter((row) => row.removedAt === null).map((row) => row.districtId);
      expect(liveNow.toSorted()).toEqual([...originalDistricts].toSorted());
    });
  });

  describe('a non-removable natural-key table (legislative_sessions) always reports restored: 0', () => {
    it('counts restored: 0 even across repeated upserts of the same key', async () => {
      const upsertSessions = () =>
        upsertByNaturalKey(
          testDatabase.db,
          legislativeSessions,
          [{ level: 'federal', identifier: '119', name: '119th Congress' }],
          {
            conflictTarget: [legislativeSessions.level, legislativeSessions.identifier],
            managedColumns: ['name'],
          },
        );

      const first = await upsertSessions();
      const second = await upsertSessions();

      expect(first).toEqual({ inserted: 1, updated: 0, unchanged: 0, restored: 0 });
      expect(second).toEqual({ inserted: 0, updated: 0, unchanged: 1, restored: 0 });
    });
  });
});
