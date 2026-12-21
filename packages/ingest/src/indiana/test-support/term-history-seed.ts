/**
 * Test support (never imported by production code): the eight recorded openstates/people fixture
 * people as dev holds them (M2-17 design §Facts), with derived `openstates:current_role` terms: the
 * initial lower bound 2025-11-18, election-day ends 2026-11-03, and 2026-11-04 starts. Holli
 * Sullivan and Alan Morrison stay unheld, so their listed files are `skipped`.
 */
import { type Chamber, type DatabaseExecutor, legislators, terms } from '@just-us/db';
import { findDistrictId } from '@just-us/db/testing';
import { OPENSTATES_TERM_SOURCE_REF } from '../load/load-people.js';
import { fixtureFileRef, type PeopleRepoFixturePerson } from './people-repo-fixtures.js';

interface SeededTerm {
  readonly districtCode: string;
  readonly startOn: string;
  readonly endOn: string | null;
}

interface SeededPerson {
  readonly fixture: PeopleRepoFixturePerson;
  readonly displayName: string;
  readonly isActive: boolean;
  readonly terms: readonly SeededTerm[];
}

/** By slug, as dev holds them. */
export const TERM_HISTORY_SEED = {
  'mark-genda': {
    fixture: 'genda',
    displayName: 'Mark Genda',
    isActive: true,
    terms: [{ districtCode: 'IN-HD-41', startOn: '2025-11-18', endOn: null }],
  },
  'michelle-davis': {
    fixture: 'davis',
    displayName: 'Michelle Davis',
    isActive: true,
    terms: [
      { districtCode: 'IN-HD-58', startOn: '2025-11-18', endOn: '2026-11-03' },
      { districtCode: 'IN-SD-41', startOn: '2026-11-04', endOn: null },
    ],
  },
  'jeff-ellington': {
    fixture: 'ellington',
    displayName: 'Jeff Ellington',
    isActive: true,
    terms: [{ districtCode: 'IN-SD-39', startOn: '2026-11-04', endOn: null }],
  },
  'mike-young': {
    fixture: 'young',
    displayName: 'Mike Young',
    isActive: true,
    terms: [{ districtCode: 'IN-SD-35', startOn: '2025-11-18', endOn: null }],
  },
  'craig-snow': {
    fixture: 'snow',
    displayName: 'Craig Snow',
    isActive: true,
    terms: [{ districtCode: 'IN-HD-22', startOn: '2025-11-18', endOn: null }],
  },
  'andy-zay': { fixture: 'zay', displayName: 'Andy Zay', isActive: false, terms: [] },
  'nick-mckinley': {
    fixture: 'mckinley',
    displayName: 'Nick McKinley',
    isActive: false,
    terms: [{ districtCode: 'IN-SD-17', startOn: '2025-11-18', endOn: '2026-11-03' }],
  },
  'greg-walker': {
    fixture: 'walker',
    displayName: 'Greg Walker',
    isActive: false,
    terms: [{ districtCode: 'IN-SD-41', startOn: '2025-11-18', endOn: '2026-11-03' }],
  },
} as const satisfies Readonly<Record<string, SeededPerson>>;

/** A slug of {@link TERM_HISTORY_SEED}. */
export type TermHistorySeedSlug = keyof typeof TERM_HISTORY_SEED;

/** The ids the seed wrote. */
export interface SeededTermHistory {
  readonly legislatorIdBySlug: ReadonlyMap<TermHistorySeedSlug, string>;
  /** `${slug} ${districtCode} ${startOn}` → term id. */
  readonly termIdByKey: ReadonlyMap<string, string>;
}

function chamberOf(districtCode: string): Chamber {
  return districtCode.startsWith('IN-SD') ? 'senate' : 'house';
}

/** Inserts the people and their derived terms (districts must be seeded: `seedAll`). */
export async function seedTermHistoryPeople(db: DatabaseExecutor): Promise<SeededTermHistory> {
  const legislatorIdBySlug = new Map<TermHistorySeedSlug, string>();
  const termIdByKey = new Map<string, string>();
  for (const [slug, person] of Object.entries(TERM_HISTORY_SEED) as [
    TermHistorySeedSlug,
    SeededPerson,
  ][]) {
    const [row] = await db
      .insert(legislators)
      .values({
        level: 'state',
        source: 'openstates',
        sourceId: fixtureFileRef(person.fixture).personIdFromFileName,
        slug,
        displayName: person.displayName,
        party: 'Republican',
        isActive: person.isActive,
      })
      .returning({ id: legislators.id });
    if (row === undefined) {
      throw new Error(`no legislator row for ${slug}`);
    }
    legislatorIdBySlug.set(slug, row.id);
    for (const term of person.terms) {
      const [inserted] = await db
        .insert(terms)
        .values({
          legislatorId: row.id,
          districtId: await findDistrictId(db, term.districtCode),
          chamber: chamberOf(term.districtCode),
          party: 'Republican',
          startOn: term.startOn,
          endOn: term.endOn,
          sourceRef: OPENSTATES_TERM_SOURCE_REF,
        })
        .returning({ id: terms.id });
      if (inserted === undefined) {
        throw new Error(`no term row for ${slug}`);
      }
      termIdByKey.set(`${slug} ${term.districtCode} ${term.startOn}`, inserted.id);
    }
  }
  return { legislatorIdBySlug, termIdByKey };
}
