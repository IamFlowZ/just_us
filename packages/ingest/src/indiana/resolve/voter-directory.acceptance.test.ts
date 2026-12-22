/**
 * Acceptance tests for the voter-directory tiers behind AC4 ("Vote positions resolve
 * surname-with-disambiguator names via `other_names`") — design §3.9's alias / generated /
 * family-name tiers, most-specific-first with no fall-through past an ambiguous tier — checked
 * against the REAL recorded 2026 roster (every curated alias must resolve to its own legislator) and
 * a handful of constructed cases for the precedence rule itself.
 */

import type { Chamber } from '@just-us/db';
import { describe, expect, it } from 'vitest';
import { mapPerson } from '../map/map-person.js';
import { normalizeNameKey } from '../map/names.js';
import { recordedCurrentPeople, recordedDirectory } from '../test-support/recorded-fixtures.js';
import { isPresidingOfficerName } from './resolve-vote-positions.js';
import {
  buildVoterDirectory,
  isEligibleInChamber,
  resolveByPersonId,
  resolveName,
  type VoterDirectoryEntry,
} from './voter-directory.js';

const REAL_DIRECTORY = recordedDirectory();

function chamberOf(entry: VoterDirectoryEntry): Chamber | null {
  return entry.terms.find((term) => term.endOn === null)?.chamber ?? entry.chambers[0] ?? null;
}

describe('resolveName against the REAL recorded roster (AC4)', () => {
  it('resolves every curated other_names alias of every real legislator back to that same legislator', () => {
    let checked = 0;
    for (const person of recordedCurrentPeople()) {
      const mapped = mapPerson(person, 'current');
      if (mapped.kind !== 'legislator' || mapped.draft.seat === null) {
        continue;
      }
      for (const alias of mapped.draft.otherNames) {
        if (normalizeNameKey(alias).length === 0) {
          continue;
        }
        const resolution = resolveName(REAL_DIRECTORY, alias, mapped.draft.seat.chamber);
        expect(resolution.kind, `alias "${alias}" for ${person.name}`).toBe('resolved');
        if (resolution.kind === 'resolved') {
          expect(resolution.personId).toBe(person.id);
        }
        checked += 1;
      }
    }
    // Guards against a fixture regression silently emptying the alias set entirely.
    expect(checked).toBeGreaterThan(0);
  });

  it('resolves every real legislator by their exact display name within their own chamber', () => {
    for (const person of recordedCurrentPeople()) {
      const mapped = mapPerson(person, 'current');
      if (mapped.kind !== 'legislator' || mapped.draft.seat === null) {
        continue;
      }
      const resolution = resolveName(REAL_DIRECTORY, person.name, mapped.draft.seat.chamber);
      expect(resolution.kind, person.name).toBe('resolved');
    }
  });

  it('a bare family name shared by two or more real legislators in the same chamber is ambiguous, not guessed', () => {
    const byChamberFamily = new Map<string, Set<string>>();
    for (const entry of REAL_DIRECTORY.entries) {
      const chamber = chamberOf(entry);
      const family = normalizeNameKey(entry.familyName ?? '');
      if (chamber === null || family.length === 0) {
        continue;
      }
      const key = `${chamber}:${family}`;
      const set = byChamberFamily.get(key) ?? new Set<string>();
      set.add(entry.legislatorId);
      byChamberFamily.set(key, set);
    }
    const shared = [...byChamberFamily.entries()].filter(([, ids]) => ids.size > 1);
    expect(shared.length).toBeGreaterThan(0); // real 2026 roster has same-surname pairs (design §3.9)
    for (const [key] of shared) {
      const [chamber, family] = key.split(':') as [Chamber, string];
      const resolution = resolveName(REAL_DIRECTORY, family, chamber);
      expect(resolution).toEqual(
        expect.objectContaining({ kind: 'unresolved', reason: 'ambiguous' }),
      );
    }
  });

  it('a family name unique within its chamber resolves via the family-name tier', () => {
    const byChamberFamily = new Map<string, string[]>();
    for (const entry of REAL_DIRECTORY.entries) {
      const chamber = chamberOf(entry);
      const family = normalizeNameKey(entry.familyName ?? '');
      if (chamber === null || family.length === 0) {
        continue;
      }
      const key = `${chamber}:${family}`;
      byChamberFamily.set(key, [...(byChamberFamily.get(key) ?? []), entry.legislatorId]);
    }
    const [uniqueKey, ids] =
      [...byChamberFamily.entries()].find(([, matches]) => matches.length === 1) ?? [];
    expect(uniqueKey).toBeDefined();
    if (uniqueKey === undefined || ids === undefined) {
      return;
    }
    const [chamber, family] = uniqueKey.split(':') as [Chamber, string];
    const resolution = resolveName(REAL_DIRECTORY, family, chamber);
    expect(resolution).toEqual({
      kind: 'resolved',
      legislatorId: ids[0],
      personId: expect.any(String),
      tier: 'family-name',
    });
  });

  it('resolveByPersonId finds a legislator by their canonical id', () => {
    const [first] = REAL_DIRECTORY.entries;
    expect(first).toBeDefined();
    if (first === undefined) {
      return;
    }
    expect(resolveByPersonId(REAL_DIRECTORY, first.personIds[0])?.legislatorId).toBe(
      first.legislatorId,
    );
    expect(resolveByPersonId(REAL_DIRECTORY, 'ocd-person/does-not-exist')).toBeNull();
  });
});

describe('resolveName: tier precedence and chamber scoping (constructed, deterministic)', () => {
  const senateWalkerG: VoterDirectoryEntry = {
    legislatorId: 'L-walker-g',
    personIds: ['ocd-person/walker-g'],
    displayName: 'Greg Walker',
    givenName: 'Greg',
    familyName: 'Walker',
    otherNames: ['Walker G'],
    chambers: ['senate'],
    terms: [{ chamber: 'senate', startOn: '2025-11-18', endOn: null, startSource: 'derived' }],
    slug: null,
  };
  const senateWalkerK: VoterDirectoryEntry = {
    legislatorId: 'L-walker-k',
    personIds: ['ocd-person/walker-k'],
    displayName: 'Kyle Walker',
    givenName: 'Kyle',
    familyName: 'Walker',
    otherNames: ['Walker K'],
    chambers: ['senate'],
    terms: [{ chamber: 'senate', startOn: '2025-11-18', endOn: null, startSource: 'derived' }],
    slug: null,
  };
  const directory = buildVoterDirectory([senateWalkerG, senateWalkerK]);

  it('resolves the curated alias tier precisely even though the bare family name is ambiguous', () => {
    expect(resolveName(directory, 'Walker G', 'senate')).toMatchObject({
      kind: 'resolved',
      legislatorId: 'L-walker-g',
      tier: 'alias',
    });
    expect(resolveName(directory, 'Walker K', 'senate')).toMatchObject({
      kind: 'resolved',
      legislatorId: 'L-walker-k',
      tier: 'alias',
    });
  });

  it('does not fall through past an ambiguous tier to a looser one', () => {
    // Family-name tier has two Walkers; there is no looser tier after it, so this must be ambiguous
    // rather than silently picking either one.
    expect(resolveName(directory, 'Walker', 'senate')).toEqual({
      kind: 'unresolved',
      reason: 'ambiguous',
      candidateCount: 2,
    });
  });

  it('a name absent from every tier is no-match, not ambiguous', () => {
    expect(resolveName(directory, 'Nobody Here', 'senate')).toEqual({
      kind: 'unresolved',
      reason: 'no-match',
      candidateCount: 0,
    });
  });

  it('a name that resolves in one chamber does not resolve in the other', () => {
    expect(resolveName(directory, 'Walker G', 'house').kind).toBe('unresolved');
  });

  it('isEligibleInChamber treats an entry with no known chamber (hydrated former member) as eligible anywhere', () => {
    const unknownChamberEntry: VoterDirectoryEntry = { ...senateWalkerG, chambers: [] };
    expect(isEligibleInChamber(unknownChamberEntry, 'house')).toBe(true);
    expect(isEligibleInChamber(unknownChamberEntry, 'senate')).toBe(true);
    expect(isEligibleInChamber(unknownChamberEntry, null)).toBe(true);
  });
});

describe('isPresidingOfficerName (AC4: "Mr. Speaker" by elimination)', () => {
  it('recognizes Mr./Madam Speaker in the House only, never in the Senate', () => {
    expect(isPresidingOfficerName('Mr. Speaker', 'house')).toBe(true);
    expect(isPresidingOfficerName('Madam Speaker', 'house')).toBe(true);
    expect(isPresidingOfficerName('Mr. Speaker', 'senate')).toBe(false);
  });

  it('is insensitive to punctuation and case (normalizeNameKey)', () => {
    expect(isPresidingOfficerName('MR SPEAKER', 'house')).toBe(true);
    expect(isPresidingOfficerName('mr.  speaker', 'house')).toBe(true);
  });

  it('does not treat an ordinary legislator name as the presiding officer', () => {
    expect(isPresidingOfficerName('Greg Walker', 'house')).toBe(false);
  });
});
