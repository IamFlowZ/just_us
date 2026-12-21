import {
  districts,
  legislatorIdentifiers,
  legislators,
  seedAll,
  terms,
  votePositions,
  votes,
} from '@just-us/db';
import { useTestDatabase, withDeletesForbidden } from '@just-us/db/testing';
import { asc, eq, isNull } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import type { OpenStatesPersonDto } from '../client/dtos.js';
import { assignLegislatorSlugs } from '../map/assign-slugs.js';
import { type LegislatorDraft, mapPerson, type PersonMappingMode } from '../map/map-person.js';
import type { ObservationWindow } from '../map/term-dates.js';
import { bundleOf, readSession2026Id } from '../test-support/bill-bundles.js';
import {
  recordedBill,
  recordedCurrentPeople,
  recordedReferencedPeople,
  recordedRosterSlice,
} from '../test-support/recorded-fixtures.js';
import { loadBillBundle } from './load-bill-bundle.js';
import { loadPeople, readLegislatorSlugs } from './load-people.js';

const FIRST_SYNC: ObservationWindow = {
  previousObservedOn: null,
  observedOn: '2026-09-27',
  latestStartedSessionStartOn: '2025-11-18',
};
const SAME_DAY: ObservationWindow = { ...FIRST_SYNC, previousObservedOn: '2026-09-27' };
/** Nov 2026 turnover: the window straddles the 2026-11-03 general election. */
const AFTER_ELECTION: ObservationWindow = {
  previousObservedOn: '2026-10-30',
  observedOn: '2026-11-12',
  latestStartedSessionStartOn: '2025-11-18',
};
/** A mid-term change first seen in March 2027. */
const MID_TERM: ObservationWindow = {
  previousObservedOn: '2027-03-01',
  observedOn: '2027-03-10',
  latestStartedSessionStartOn: '2025-11-18',
};
const HUNLEY_ID = 'ocd-person/f22b3c5a-950d-4e0c-83c8-bf9a7c005c73';
const SOFT_DELETE_TABLES = ['terms', 'legislators', 'legislator_identifiers'];

function draftsOf(
  people: readonly OpenStatesPersonDto[],
  mode: PersonMappingMode,
): LegislatorDraft[] {
  return people.flatMap((person) => {
    const mapped = mapPerson(person, mode);
    return mapped.kind === 'legislator' ? [mapped.draft] : [];
  });
}

describe('loadPeople', () => {
  const database = useTestDatabase();

  beforeEach(async () => {
    await seedAll(database.db);
  });

  async function load(
    people: readonly OpenStatesPersonDto[],
    window: ObservationWindow,
    options: { readonly mode?: PersonMappingMode; readonly deactivateMissing?: boolean } = {},
  ) {
    const mode = options.mode ?? 'current';
    const drafts = draftsOf(people, mode);
    const { existingSlugBySourceId, takenSlugs } = await readLegislatorSlugs(database.db);
    return loadPeople(database.db, {
      drafts,
      slugs: assignLegislatorSlugs(drafts, existingSlugBySourceId, takenSlugs),
      window,
      mode,
      deactivateMissing: options.deactivateMissing ?? true,
    });
  }

  async function termsOf(personId: string) {
    return database.db
      .select({
        code: districts.code,
        startOn: terms.startOn,
        endOn: terms.endOn,
        party: terms.party,
        sourceRef: terms.sourceRef,
      })
      .from(terms)
      .innerJoin(legislators, eq(legislators.id, terms.legislatorId))
      .innerJoin(districts, eq(districts.id, terms.districtId))
      .where(eq(legislators.sourceId, personId))
      .orderBy(asc(terms.startOn));
  }

  async function hunley() {
    const [row] = await database.db
      .select()
      .from(legislators)
      .where(eq(legislators.sourceId, HUNLEY_ID));
    return row;
  }

  it('first sync: 150 legislators with identifiers and open terms on their districts; a same-day re-run changes nothing', () =>
    withDeletesForbidden(database.pool, SOFT_DELETE_TABLES, async () => {
      const roster = recordedCurrentPeople();
      expect(await load(roster, FIRST_SYNC)).toMatchObject({
        inserted: 150,
        deactivated: 0,
        seatsUnresolved: 0,
        termsOpened: { 'initial-lower-bound': 150 },
      });
      expect(await termsOf(HUNLEY_ID)).toEqual([
        {
          code: 'IN-SD-46',
          startOn: '2025-11-18',
          endOn: null,
          party: 'Democratic',
          sourceRef: 'openstates:current_role',
        },
      ]);
      expect(await hunley()).toMatchObject({
        slug: 'andrea-hunley',
        isActive: true,
        email: 's46@iga.in.gov',
        party: 'Democratic',
      });
      expect(JSON.stringify((await hunley())?.raw)).toContain('A.M. Hunley');
      expect(
        await database.db
          .select()
          .from(legislatorIdentifiers)
          .where(eq(legislatorIdentifiers.value, HUNLEY_ID)),
      ).toHaveLength(1);

      const before = await database.db.select().from(terms).orderBy(asc(terms.id));
      expect(await load(roster, SAME_DAY)).toMatchObject({
        inserted: 0,
        updated: 0,
        unchanged: 150,
        termsUnchanged: 150,
        deactivated: 0,
      });
      expect(await database.db.select().from(terms).orderBy(asc(terms.id))).toEqual(before);
    }));

  it('a member missing from a complete roster is marked inactive with the term closed at the election, keeping the row and their votes; an incomplete roster deactivates nobody; a return opens a fresh term', () =>
    withDeletesForbidden(database.pool, SOFT_DELETE_TABLES, async () => {
      const roster = recordedRosterSlice(11, [HUNLEY_ID]);
      await load(roster, FIRST_SYNC);
      const sessionId = await readSession2026Id(database.db);
      await loadBillBundle(database.db, bundleOf(recordedBill('HB 1065'), sessionId), null);
      const original = await hunley();
      const [somePosition] = await database.db.select().from(votePositions).limit(1);
      await database.db
        .update(votePositions)
        .set({ legislatorId: original?.id ?? null })
        .where(eq(votePositions.id, somePosition?.id ?? ''));

      const without = roster.filter((person) => person.id !== HUNLEY_ID);
      expect((await load(without, AFTER_ELECTION, { deactivateMissing: false })).deactivated).toBe(
        0,
      );
      expect((await hunley())?.isActive).toBe(true);

      expect(await load(without, AFTER_ELECTION)).toMatchObject({
        deactivated: 1,
        termsClosed: { 'general-election': 1 },
      });
      expect(await hunley()).toMatchObject({ id: original?.id, isActive: false });
      expect(await termsOf(HUNLEY_ID)).toEqual([
        {
          code: 'IN-SD-46',
          startOn: '2025-11-18',
          endOn: '2026-11-03',
          party: 'Democratic',
          sourceRef: 'openstates:current_role',
        },
      ]);
      const [position] = await database.db
        .select()
        .from(votePositions)
        .where(eq(votePositions.id, somePosition?.id ?? ''));
      expect(position?.legislatorId).toBe(original?.id);
      expect(await database.db.select().from(votes).where(isNull(votes.removedAt))).toHaveLength(2);

      expect(await load(roster, MID_TERM)).toMatchObject({
        termsOpened: { 'run-date': 1 },
        deactivated: 0,
      });
      expect(await hunley()).toMatchObject({ id: original?.id, isActive: true });
      expect((await termsOf(HUNLEY_ID)).map((term) => [term.startOn, term.endOn])).toEqual([
        ['2025-11-18', '2026-11-03'],
        ['2027-03-10', null],
      ]);
    }));

  it('a district change closes the old term and opens the new one; a party switch updates the open term; slugs never change', () =>
    withDeletesForbidden(database.pool, SOFT_DELETE_TABLES, async () => {
      const roster = recordedRosterSlice(5, [HUNLEY_ID]);
      await load(roster, FIRST_SYNC);
      const edited = (edit: (person: OpenStatesPersonDto) => OpenStatesPersonDto) =>
        roster.map((person) => (person.id === HUNLEY_ID ? edit(person) : person));

      const switched = edited((person) => ({
        ...person,
        party: 'Independent',
        name: 'Andrea M. Hunley',
      }));
      expect(await load(switched, MID_TERM)).toMatchObject({
        updated: 1,
        termsClosed: { 'run-date': 0 },
      });
      expect(await termsOf(HUNLEY_ID)).toEqual([
        {
          code: 'IN-SD-46',
          startOn: '2025-11-18',
          endOn: null,
          party: 'Independent',
          sourceRef: 'openstates:current_role',
        },
      ]);
      expect(await hunley()).toMatchObject({
        slug: 'andrea-hunley',
        displayName: 'Andrea M. Hunley',
      });

      const moved = edited((person) =>
        person.current_role === null || person.current_role === undefined
          ? person
          : {
              ...person,
              party: 'Independent',
              current_role: { ...person.current_role, district: '45' },
            },
      );
      expect(
        await load(moved, {
          ...MID_TERM,
          previousObservedOn: '2027-03-10',
          observedOn: '2027-03-20',
        }),
      ).toMatchObject({
        termsClosed: { 'run-date': 1 },
        termsOpened: { 'run-date': 1 },
      });
      expect(await termsOf(HUNLEY_ID)).toEqual([
        {
          code: 'IN-SD-46',
          startOn: '2025-11-18',
          endOn: '2027-03-19',
          party: 'Independent',
          sourceRef: 'openstates:current_role',
        },
        {
          code: 'IN-SD-45',
          startOn: '2027-03-20',
          endOn: null,
          party: 'Independent',
          sourceRef: 'openstates:current_role',
        },
      ]);
    }));

  it('loads a referenced former member inactive without a term, and never flips an active member to inactive', async () => {
    await load(recordedRosterSlice(3, [HUNLEY_ID]), FIRST_SYNC);
    expect(
      await load(recordedReferencedPeople(), FIRST_SYNC, {
        mode: 'referenced',
        deactivateMissing: false,
      }),
    ).toMatchObject({ inserted: 1, deactivated: 0 });
    const [zay] = await database.db
      .select()
      .from(legislators)
      .where(eq(legislators.displayName, 'Andy Zay'));
    expect(zay).toMatchObject({ isActive: false, slug: 'andy-zay' });
    expect(
      await database.db
        .select()
        .from(terms)
        .where(eq(terms.legislatorId, zay?.id ?? '')),
    ).toEqual([]);

    await load(recordedRosterSlice(0, [HUNLEY_ID]), FIRST_SYNC, {
      mode: 'referenced',
      deactivateMissing: false,
    });
    expect((await hunley())?.isActive).toBe(true);
  });

  /** Hunley's term rows, live or removed, with the M2-17 source columns. */
  async function hunleyTermRows() {
    return database.db
      .select({
        id: terms.id,
        startOn: terms.startOn,
        endOn: terms.endOn,
        startSource: terms.startSource,
        endSource: terms.endSource,
        removedAt: terms.removedAt,
        updatedAt: terms.updatedAt,
      })
      .from(terms)
      .innerJoin(legislators, eq(legislators.id, terms.legislatorId))
      .where(eq(legislators.sourceId, HUNLEY_ID))
      .orderBy(asc(terms.startOn));
  }

  it('M2-17: a daily load leaves a published open term alone (start and start_source kept)', async () => {
    await load(recordedRosterSlice(3, [HUNLEY_ID]), FIRST_SYNC);
    const [derived] = await hunleyTermRows();
    if (derived === undefined) {
      throw new Error('Hunley has a term after the first sync');
    }
    // What the backfill does on a re-date: the derived row removed, a published row in its place.
    await database.db
      .update(terms)
      .set({ removedAt: new Date('2026-12-21T15:00:00Z') })
      .where(eq(terms.id, derived.id));
    const [hunleyRow] = await database.db
      .select({ id: legislators.id })
      .from(legislators)
      .where(eq(legislators.sourceId, HUNLEY_ID));
    const [district] = await database.db
      .select({ id: districts.id })
      .from(districts)
      .where(eq(districts.code, 'IN-SD-46'));
    await database.db.insert(terms).values({
      legislatorId: hunleyRow?.id ?? '',
      districtId: district?.id ?? '',
      chamber: 'senate',
      party: 'Democratic',
      startOn: '2018-11-07',
      endOn: null,
      sourceRef: 'openstates:current_role',
      startSource: 'published',
    });
    const before = await hunleyTermRows();

    const outcome = await withDeletesForbidden(database.pool, SOFT_DELETE_TABLES, () =>
      load(recordedRosterSlice(3, [HUNLEY_ID]), SAME_DAY),
    );
    expect(outcome).toMatchObject({ termsUnchanged: 4, termsRestored: 0 });
    expect(await hunleyTermRows()).toEqual(before);
  });

  it('M2-17: reopening a row that carries a published end writes end_source derived (the open-end check holds)', async () => {
    await load(recordedRosterSlice(3, [HUNLEY_ID]), FIRST_SYNC);
    const [opened] = await hunleyTermRows();
    if (opened === undefined) {
      throw new Error('Hunley has a term after the first sync');
    }
    // A closed term whose end the backfill took from the source.
    await database.db
      .update(terms)
      .set({ endOn: '2026-01-28', endSource: 'published', startSource: 'published' })
      .where(eq(terms.id, opened.id));

    // The same first-sync window opens the same key again: the row is reopened in place.
    await load(recordedRosterSlice(3, [HUNLEY_ID]), FIRST_SYNC);
    expect(await hunleyTermRows()).toEqual([
      expect.objectContaining({
        id: opened.id,
        startOn: '2025-11-18',
        endOn: null,
        startSource: 'published',
        endSource: 'derived',
        removedAt: null,
      }),
    ]);
  });
});
