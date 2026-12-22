import { legislators, seedAll, terms } from '@just-us/db';
import { useTestDatabase } from '@just-us/db/testing';
import { eq, sql } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { assignLegislatorSlugs } from '../map/assign-slugs.js';
import { type LegislatorDraft, mapPerson } from '../map/map-person.js';
import { recordedCurrentPeople } from '../test-support/recorded-fixtures.js';
import { loadPeople, readLegislatorSlugs } from './load-people.js';
import { readVoterDirectoryEntries } from './read-voter-directory.js';

const HUNLEY_ID = 'ocd-person/f22b3c5a-950d-4e0c-83c8-bf9a7c005c73';
const WINDOW = {
  previousObservedOn: null,
  observedOn: '2026-09-27',
  latestStartedSessionStartOn: '2025-11-18',
};

describe('readVoterDirectoryEntries', () => {
  const database = useTestDatabase();

  beforeEach(async () => {
    await seedAll(database.db);
    const people = recordedCurrentPeople().filter(
      (person) => person.id === HUNLEY_ID || person.name === 'Greg Walker',
    );
    const drafts = people.flatMap((person): LegislatorDraft[] => {
      const mapped = mapPerson(person, 'current');
      return mapped.kind === 'legislator' ? [mapped.draft] : [];
    });
    const { existingSlugBySourceId, takenSlugs } = await readLegislatorSlugs(database.db);
    await loadPeople(database.db, {
      drafts,
      slugs: assignLegislatorSlugs(drafts, existingSlugBySourceId, takenSlugs),
      window: WINDOW,
      mode: 'current',
      deactivateMissing: false,
    });
  });

  it('keeps a closed term, so a member who has left still held the seat on past vote dates', async () => {
    await database.db.execute(
      sql`update terms set end_on = '2026-06-30' where legislator_id = (select id from legislators where source_id = ${HUNLEY_ID})`,
    );
    const entries = await readVoterDirectoryEntries(database.db);
    const hunley = entries.find((entry) => entry.personIds[0] === HUNLEY_ID);
    expect(hunley).toMatchObject({
      chambers: ['senate'],
      terms: [
        { chamber: 'senate', startOn: '2025-11-18', endOn: '2026-06-30', startSource: 'derived' },
      ],
    });
  });

  it('reads aliases from raw, chambers from live terms, the open term and the slug', async () => {
    const entries = await readVoterDirectoryEntries(database.db);
    const hunley = entries.find((entry) => entry.personIds[0] === HUNLEY_ID);
    expect(hunley).toMatchObject({
      slug: 'andrea-hunley',
      displayName: 'Andrea Hunley',
      givenName: 'Andrea',
      familyName: 'Hunley',
      otherNames: ['A. Hunley', 'A.M. Hunley', 'Hunley, A.'],
      chambers: ['senate'],
      terms: [{ chamber: 'senate', startOn: '2025-11-18', endOn: null, startSource: 'derived' }],
    });
  });

  it("M2-21: carries each live term's start source, published and the default derived", async () => {
    await database.db.execute(
      sql`update terms set start_source = 'published', start_on = '2022-11-09' where legislator_id = (select id from legislators where source_id = ${HUNLEY_ID})`,
    );
    const entries = await readVoterDirectoryEntries(database.db);
    expect(entries.find((entry) => entry.personIds[0] === HUNLEY_ID)?.terms).toEqual([
      { chamber: 'senate', startOn: '2022-11-09', endOn: null, startSource: 'published' },
    ]);
    expect(entries.find((entry) => entry.displayName === 'Greg Walker')?.terms).toEqual([
      { chamber: 'senate', startOn: '2025-11-18', endOn: null, startSource: 'derived' },
    ]);
  });

  it("keeps a deactivated member's aliases; ignores removed terms; indexes merged person ids", async () => {
    await database.db
      .update(legislators)
      .set({ isActive: false })
      .where(eq(legislators.sourceId, HUNLEY_ID));
    await database.db.execute(
      sql`update terms set removed_at = now() where legislator_id = (select id from legislators where source_id = ${HUNLEY_ID})`,
    );
    // Synthetic: upstream merged a duplicate person into Greg Walker.
    await database.db
      .update(legislators)
      .set({
        raw: sql`jsonb_set(raw, '{other_identifiers}', '[{"identifier": "ocd-person/00000000-0000-4000-8000-000000000042", "scheme": "openstates"}]'::jsonb)`,
      })
      .where(eq(legislators.displayName, 'Greg Walker'));
    const entries = await readVoterDirectoryEntries(database.db);
    const hunley = entries.find((entry) => entry.personIds[0] === HUNLEY_ID);
    expect(hunley).toMatchObject({
      otherNames: ['A. Hunley', 'A.M. Hunley', 'Hunley, A.'],
      chambers: [],
      terms: [],
    });
    const walker = entries.find((entry) => entry.displayName === 'Greg Walker');
    expect(walker?.personIds).toEqual([
      expect.stringMatching(/^ocd-person\//),
      'ocd-person/00000000-0000-4000-8000-000000000042',
    ]);
    expect(await database.db.select().from(terms)).toHaveLength(2);
  });
});
