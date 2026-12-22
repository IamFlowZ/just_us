import type { Chamber } from '@just-us/db';
import { describe, expect, it } from 'vitest';
import {
  recordedCurrentPeople,
  recordedDirectory,
  recordedDirectoryEntries,
  recordedLegislatorId,
} from '../test-support/recorded-fixtures.js';
import {
  buildTierKeys,
  buildVoterDirectory,
  heldSeatOn,
  heldSeatOnWithOpenFirstTerm,
  isEligibleInChamber,
  type NameMatchTier,
  resolveByPersonId,
  resolveName,
  type VoterDirectoryEntry,
} from './voter-directory.js';

function personIdOf(name: string): string {
  const person = recordedCurrentPeople().find((candidate) => candidate.name === name);
  if (person === undefined) {
    throw new Error(`${name} is not in the recorded roster`);
  }
  return person.id;
}

/**
 * Design §3.9's disambiguator table, as printed on real 2026 roll-call PDFs, against the roster
 * recorded from /people on 2026-09-27: [printed name, chamber, legislator, tier].
 */
const PRINTED_NAMES: readonly (readonly [string, Chamber, string, NameMatchTier])[] = [
  ['Walker G', 'senate', 'Greg Walker', 'alias'],
  ['Walker K', 'senate', 'Kyle Walker', 'alias'],
  ['Jackson, L', 'senate', 'La Keisha Jackson', 'alias'],
  ['Jackson, C', 'house', 'Carolyn Jackson', 'alias'],
  ['Ford J.D.', 'senate', 'J.D. Ford', 'alias'],
  ['Smith, H', 'house', 'Hunter Smith', 'alias'],
  ['Smith, V', 'house', 'Vernon Smith', 'alias'],
  ['Miller, D', 'house', 'Doug Miller', 'alias'],
  ['Miller, K', 'house', 'Kyle Miller', 'alias'],
  ['Pierce, K', 'house', 'Kyle Pierce', 'alias'],
  ['Pierce, M', 'house', 'Matt Pierce', 'alias'],
  ['Johnson, B', 'house', 'Blake Johnson', 'alias'],
  ['Garcia Wilburn', 'house', 'Victoria Garcia Wilburn', 'family-name'],
  ['Dant Chesser', 'house', 'Wendy Dant Chesser', 'family-name'],
  ['Leising', 'senate', 'Jean Leising', 'family-name'],
  ['Alexander', 'senate', 'Scott Alexander', 'family-name'],
];

describe('resolveName against the recorded roster', () => {
  const directory = recordedDirectory();

  it.each(PRINTED_NAMES)('%s (%s) → %s via %s', (printed, chamber, legislator, tier) => {
    const personId = personIdOf(legislator);
    expect(resolveName(directory, printed, chamber)).toEqual({
      kind: 'resolved',
      legislatorId: recordedLegislatorId(personId),
      personId,
      tier,
    });
  });

  it('leaves a bare surname shared by two senators ambiguous, without falling through', () => {
    expect(resolveName(directory, 'Walker', 'senate')).toEqual({
      kind: 'unresolved',
      reason: 'ambiguous',
      candidateCount: 2,
    });
  });

  it('never crosses chambers: "Jackson, L" is a senator, so it matches no representative', () => {
    expect(resolveName(directory, 'Jackson, L', 'house')).toEqual({
      kind: 'unresolved',
      reason: 'no-match',
      candidateCount: 0,
    });
    expect(resolveName(directory, 'Greg Walker', 'house')).toMatchObject({ reason: 'no-match' });
  });

  it('ignores punctuation and case the way the PDFs and the people repo vary them', () => {
    const laKeisha = recordedLegislatorId(personIdOf('La Keisha Jackson'));
    for (const printed of ['Jackson, L.', 'JACKSON L', 'jackson,  l']) {
      expect(resolveName(directory, printed, 'senate')).toMatchObject({
        kind: 'resolved',
        legislatorId: laKeisha,
      });
    }
    expect(resolveName(directory, '', 'senate')).toMatchObject({ reason: 'no-match' });
  });
});

describe('generated keys and directory rules (synthetic variants of recorded entries)', () => {
  it('resolves disambiguator forms from given and family names alone when other_names are empty', () => {
    const withoutAliases = recordedDirectoryEntries().map((entry) => ({
      ...entry,
      otherNames: [],
    }));
    const directory = buildVoterDirectory(withoutAliases);
    expect(resolveName(directory, 'Walker G', 'senate')).toMatchObject({
      legislatorId: recordedLegislatorId(personIdOf('Greg Walker')),
      tier: 'generated',
    });
    expect(resolveName(directory, 'Ford J.D.', 'senate')).toMatchObject({
      legislatorId: recordedLegislatorId(personIdOf('J.D. Ford')),
      tier: 'generated',
    });
    expect(resolveName(directory, 'Smith, V', 'house')).toMatchObject({
      legislatorId: recordedLegislatorId(personIdOf('Vernon Smith')),
      tier: 'generated',
    });
  });

  it('keys an entry per tier: alias (names), generated (initials), family name', () => {
    const [ford] = recordedDirectoryEntries().filter((entry) => entry.displayName === 'J.D. Ford');
    if (ford === undefined) {
      throw new Error('J.D. Ford missing');
    }
    expect(buildTierKeys(ford)).toEqual({
      alias: ['jd ford', 'ford jd', 'ford j', 'j ford'],
      generated: ['ford j', 'ford jd', 'j ford'],
      'family-name': ['ford'],
    });
  });

  it('resolves a merged-away person id to the surviving legislator', () => {
    const entry: VoterDirectoryEntry = {
      legislatorId: 'legislator-1',
      personIds: [
        'ocd-person/aaaaaaaa-0000-0000-0000-000000000001',
        'ocd-person/bbbbbbbb-0000-0000-0000-000000000002',
      ],
      displayName: 'Test Person',
      givenName: 'Test',
      familyName: 'Person',
      otherNames: [],
      chambers: ['house'],
      terms: [],
      slug: null,
    };
    const directory = buildVoterDirectory([entry]);
    expect(resolveByPersonId(directory, 'ocd-person/bbbbbbbb-0000-0000-0000-000000000002')).toBe(
      entry,
    );
    expect(
      resolveByPersonId(directory, 'ocd-person/cccccccc-0000-0000-0000-000000000003'),
    ).toBeNull();
  });

  it('treats an entry without known chambers (a hydrated former member) as eligible in both', () => {
    const formerMember: VoterDirectoryEntry = {
      legislatorId: 'legislator-zay',
      personIds: ['ocd-person/85c3a6e4-8292-4e3f-a8f4-475aede6b9d6'],
      displayName: 'Andy Zay',
      givenName: 'Andy',
      familyName: 'Zay',
      otherNames: ['A. Zay', 'A.R. Zay', 'Zay, A.'],
      chambers: [],
      terms: [],
      slug: null,
    };
    expect(isEligibleInChamber(formerMember, 'senate')).toBe(true);
    expect(isEligibleInChamber(formerMember, 'house')).toBe(true);
    const directory = buildVoterDirectory([...recordedDirectoryEntries(), formerMember]);
    expect(resolveName(directory, 'Zay', 'senate')).toMatchObject({
      legislatorId: 'legislator-zay',
      tier: 'family-name',
    });
  });

  it('heldSeatOn: inclusive dates, open terms, closed terms and the chamber', () => {
    const [entry] = recordedDirectoryEntries();
    if (entry === undefined) {
      throw new Error('roster too small');
    }
    const member: VoterDirectoryEntry = {
      ...entry,
      terms: [
        { chamber: 'house', startOn: '2023-11-22', endOn: '2024-11-05', startSource: 'derived' },
        { chamber: 'senate', startOn: '2024-11-06', endOn: null, startSource: 'derived' },
      ],
    };
    expect(heldSeatOn(member, 'house', '2023-11-21')).toBe(false);
    expect(heldSeatOn(member, 'house', '2023-11-22')).toBe(true);
    expect(heldSeatOn(member, 'house', '2024-11-05')).toBe(true);
    expect(heldSeatOn(member, 'house', '2024-11-06')).toBe(false);
    expect(heldSeatOn(member, 'senate', '2024-11-05')).toBe(false);
    expect(heldSeatOn(member, 'senate', '2030-01-01')).toBe(true);
    expect(heldSeatOn({ ...member, terms: [] }, 'senate', '2026-02-24')).toBe(false);
  });

  it('drops a person id two legislators claim and reports it, rather than failing the run', () => {
    const [first, second] = recordedDirectoryEntries();
    if (first === undefined || second === undefined) {
      throw new Error('roster too small');
    }
    const claimed = first.personIds[0];
    const claimant: VoterDirectoryEntry = {
      ...second,
      personIds: [second.personIds[0], claimed],
    };
    const directory = buildVoterDirectory([first, claimant]);
    expect(directory.personIdConflicts).toEqual([
      { personId: claimed, legislatorIds: [first.legislatorId, second.legislatorId] },
    ]);
    // The id resolves to nobody; each claimant's other ids and names still work.
    expect(resolveByPersonId(directory, claimed)).toBeNull();
    expect(resolveByPersonId(directory, second.personIds[0])).toBe(claimant);
    expect(resolveName(directory, first.displayName, null)).toMatchObject({
      kind: 'resolved',
      legislatorId: first.legislatorId,
    });
    // One legislator listing an id twice is no conflict.
    expect(
      buildVoterDirectory([{ ...first, personIds: [claimed, claimed] }]).personIdConflicts,
    ).toEqual([]);
  });
});

describe('heldSeatOnWithOpenFirstTerm (M2-14 D1, M2-21)', () => {
  const entry = (terms: VoterDirectoryEntry['terms']): VoterDirectoryEntry => ({
    legislatorId: 'L:x',
    personIds: ['ocd-person/x'],
    displayName: 'X Y',
    givenName: 'X',
    familyName: 'Y',
    otherNames: [],
    chambers: [...new Set(terms.map((term) => term.chamber))],
    terms,
    slug: null,
  });

  it('ignores the start of the earliest term, which heldSeatOn does not', () => {
    const derived = entry([
      { chamber: 'senate', startOn: '2026-11-04', endOn: null, startSource: 'derived' },
    ]);
    expect(heldSeatOnWithOpenFirstTerm(derived, 'senate', '2025-11-18')).toBe(true);
    expect(heldSeatOn(derived, 'senate', '2025-11-18')).toBe(false);
    expect(heldSeatOnWithOpenFirstTerm(derived, 'house', '2025-11-18')).toBe(false);
  });

  it('keeps end_on as a bound, and the start of any later term', () => {
    const mover = entry([
      { chamber: 'house', startOn: '2022-11-09', endOn: '2024-11-05', startSource: 'derived' },
      { chamber: 'senate', startOn: '2024-11-06', endOn: null, startSource: 'derived' },
    ]);
    expect(heldSeatOnWithOpenFirstTerm(mover, 'house', '2020-01-01')).toBe(true);
    expect(heldSeatOnWithOpenFirstTerm(mover, 'house', '2024-11-06')).toBe(false);
    expect(heldSeatOnWithOpenFirstTerm(mover, 'senate', '2024-11-05')).toBe(false);
    expect(heldSeatOnWithOpenFirstTerm(mover, 'senate', '2024-11-06')).toBe(true);
  });

  it('is false with no terms', () => {
    expect(heldSeatOnWithOpenFirstTerm(entry([]), 'senate', '2025-11-18')).toBe(false);
  });

  it('M2-21: a published earliest start after the vote does not seat', () => {
    const published = entry([
      { chamber: 'senate', startOn: '2026-11-04', endOn: null, startSource: 'published' },
    ]);
    expect(heldSeatOnWithOpenFirstTerm(published, 'senate', '2025-11-18')).toBe(false);
    expect(heldSeatOnWithOpenFirstTerm(published, 'senate', '2026-11-04')).toBe(true);
  });

  it('M2-21: a published earliest closed term seats strictly inside its dates', () => {
    const published = entry([
      { chamber: 'house', startOn: '2022-11-09', endOn: '2024-11-05', startSource: 'published' },
    ]);
    expect(heldSeatOnWithOpenFirstTerm(published, 'house', '2023-02-01')).toBe(true);
    expect(heldSeatOnWithOpenFirstTerm(published, 'house', '2022-11-08')).toBe(false);
    expect(heldSeatOnWithOpenFirstTerm(published, 'house', '2024-11-06')).toBe(false);
  });

  it('M2-21: two earliest terms on the same day are judged by their own sources', () => {
    const mixed = entry([
      { chamber: 'house', startOn: '2026-11-04', endOn: null, startSource: 'published' },
      { chamber: 'house', startOn: '2026-11-04', endOn: null, startSource: 'derived' },
    ]);
    expect(heldSeatOnWithOpenFirstTerm(mixed, 'house', '2025-11-18')).toBe(true);
    const bothPublished = entry([
      { chamber: 'house', startOn: '2026-11-04', endOn: null, startSource: 'published' },
      { chamber: 'house', startOn: '2026-11-04', endOn: null, startSource: 'published' },
    ]);
    expect(heldSeatOnWithOpenFirstTerm(bothPublished, 'house', '2025-11-18')).toBe(false);
  });

  it('M2-21: a mover with a derived earliest House term and a published Senate term', () => {
    const mover = entry([
      { chamber: 'house', startOn: '2022-11-09', endOn: '2024-11-05', startSource: 'derived' },
      { chamber: 'senate', startOn: '2024-11-06', endOn: null, startSource: 'published' },
    ]);
    expect(heldSeatOnWithOpenFirstTerm(mover, 'house', '2020-01-01')).toBe(true);
    expect(heldSeatOnWithOpenFirstTerm(mover, 'senate', '2024-11-05')).toBe(false);
    expect(heldSeatOnWithOpenFirstTerm(mover, 'senate', '2024-11-06')).toBe(true);
  });
});
