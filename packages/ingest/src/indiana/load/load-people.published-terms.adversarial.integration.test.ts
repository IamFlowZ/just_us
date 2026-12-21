/**
 * M2-17 tester: the daily people step after a backfill. It must keep `published` starts (never flip
 * one back to `derived`), close a published-start term with a derived end, and open new terms as
 * derived/derived.
 */
import { legislators, seedAll, terms } from '@just-us/db';
import { useTestDatabase, withDeletesForbidden } from '@just-us/db/testing';
import { asc, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import type { OpenStatesPersonDto } from '../client/dtos.js';
import { assignLegislatorSlugs } from '../map/assign-slugs.js';
import { type LegislatorDraft, mapPerson, type PersonMappingMode } from '../map/map-person.js';
import type { ObservationWindow } from '../map/term-dates.js';
import { recordedRosterSlice } from '../test-support/recorded-fixtures.js';
import { loadPeople, readLegislatorSlugs } from './load-people.js';

const HUNLEY_ID = 'ocd-person/f22b3c5a-950d-4e0c-83c8-bf9a7c005c73';
const FIRST_SYNC: ObservationWindow = {
  previousObservedOn: null,
  observedOn: '2026-09-27',
  latestStartedSessionStartOn: '2025-11-18',
};
const LATER: ObservationWindow = {
  previousObservedOn: '2027-03-10',
  observedOn: '2027-03-20',
  latestStartedSessionStartOn: '2025-11-18',
};
const TABLES = ['terms', 'legislators', 'legislator_identifiers'];

function draftsOf(people: readonly OpenStatesPersonDto[]): LegislatorDraft[] {
  return people.flatMap((person) => {
    const mapped = mapPerson(person, 'current' satisfies PersonMappingMode);
    return mapped.kind === 'legislator' ? [mapped.draft] : [];
  });
}

describe('loadPeople after a term-history backfill', () => {
  const database = useTestDatabase();

  beforeEach(async () => {
    await seedAll(database.db);
  });

  async function load(people: readonly OpenStatesPersonDto[], window: ObservationWindow) {
    const drafts = draftsOf(people);
    const { existingSlugBySourceId, takenSlugs } = await readLegislatorSlugs(database.db);
    return loadPeople(database.db, {
      drafts,
      slugs: assignLegislatorSlugs(drafts, existingSlugBySourceId, takenSlugs),
      window,
      mode: 'current',
      deactivateMissing: true,
    });
  }

  async function hunleyTerms() {
    return database.db
      .select({
        startOn: terms.startOn,
        endOn: terms.endOn,
        startSource: terms.startSource,
        endSource: terms.endSource,
        removedAt: terms.removedAt,
      })
      .from(terms)
      .innerJoin(legislators, eq(legislators.id, terms.legislatorId))
      .where(eq(legislators.sourceId, HUNLEY_ID))
      .orderBy(asc(terms.startOn));
  }

  async function backfillHunley(): Promise<void> {
    await database.db
      .update(terms)
      .set({ startOn: '2018-11-07', startSource: 'published' })
      .where(eq(terms.sourceRef, 'openstates:current_role'));
  }

  it('a district move closes the published-start term (start stays published, end derived) and opens a derived term', async () => {
    const roster = recordedRosterSlice(5, [HUNLEY_ID]);
    await load(roster, FIRST_SYNC);
    await backfillHunley();
    const moved = roster.map((person) =>
      person.id === HUNLEY_ID && person.current_role !== null && person.current_role !== undefined
        ? { ...person, current_role: { ...person.current_role, district: '45' } }
        : person,
    );
    await withDeletesForbidden(database.pool, TABLES, () => load(moved, LATER));
    expect(await hunleyTerms()).toEqual([
      {
        startOn: '2018-11-07',
        endOn: '2027-03-19',
        startSource: 'published',
        endSource: 'derived',
        removedAt: null,
      },
      {
        startOn: '2027-03-20',
        endOn: null,
        startSource: 'derived',
        endSource: 'derived',
        removedAt: null,
      },
    ]);
  });

  it('a member missing from a complete roster is closed with a derived end and a published start is kept', async () => {
    const roster = recordedRosterSlice(5, [HUNLEY_ID]);
    await load(roster, FIRST_SYNC);
    await backfillHunley();
    await withDeletesForbidden(database.pool, TABLES, () =>
      load(
        roster.filter((person) => person.id !== HUNLEY_ID),
        LATER,
      ),
    );
    const [only, ...rest] = await hunleyTerms();
    expect(rest).toEqual([]);
    expect(only).toMatchObject({
      startOn: '2018-11-07',
      startSource: 'published',
      endSource: 'derived',
    });
    expect(only?.endOn).not.toBeNull();
    expect(only?.removedAt).toBeNull();
  });

  it('repeated daily loads never change a published open term (three runs, identical rows)', async () => {
    const roster = recordedRosterSlice(5, [HUNLEY_ID]);
    await load(roster, FIRST_SYNC);
    await backfillHunley();
    const before = await hunleyTerms();
    for (let day = 0; day < 3; day += 1) {
      await load(roster, { ...FIRST_SYNC, previousObservedOn: '2026-09-27' });
    }
    expect(await hunleyTerms()).toEqual(before);
  });
});
