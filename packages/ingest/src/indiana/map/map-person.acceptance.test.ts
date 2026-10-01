/**
 * Acceptance tests for AC2 ("People upserted with terms and districts (district string like `46`
 * maps to `IN-SD-46`); people missing from the API are marked inactive, never deleted; `other_names`
 * retained for vote matching") — the pure mapPerson/mapSeat/chooseWebsiteUrl layer, derived from the
 * card and docs/design/M1-06-open-states.md §3.6, using the real recorded 2026 roster.
 */
import { describe, expect, it } from 'vitest';
import type { OpenStatesPersonDto } from '../client/dtos.js';
import { recordedCurrentPeople } from '../test-support/recorded-fixtures.js';
import { formatIndianaStateDistrictCode } from './district-code.js';
import { chooseWebsiteUrl, holdsLegislativeSeat, mapPerson } from './map-person.js';

function findByName(name: string): OpenStatesPersonDto {
  const person = recordedCurrentPeople().find((candidate) => candidate.name === name);
  if (person === undefined) {
    throw new Error(`Fixture roster has no recorded person named "${name}"`);
  }
  return person;
}

describe('mapPerson (AC2)', () => {
  it("maps Andrea Hunley's real senate district ('46') to IN-SD-46 with other_names retained", () => {
    const hunley = findByName('Andrea Hunley');
    const mapped = mapPerson(hunley, 'current');

    expect(mapped.kind).toBe('legislator');
    if (mapped.kind !== 'legislator') {
      return;
    }
    expect(mapped.draft.seat).toEqual({ chamber: 'senate', districtCode: 'IN-SD-46' });
    expect(mapped.draft.row.isActive).toBe(true);
    expect(mapped.draft.row.source).toBe('openstates');
    expect(mapped.draft.row.sourceId).toBe(hunley.id);
    // AC2: other_names retained for vote matching, both on the draft and inside raw (S1).
    expect(mapped.draft.otherNames).toEqual(hunley.other_names.map((entry) => entry.name));
    expect(mapped.draft.otherNames.length).toBeGreaterThan(0);
    expect((mapped.draft.row.raw as OpenStatesPersonDto).other_names).toEqual(hunley.other_names);
    expect(mapped.draft.identifiers).toContainEqual({ scheme: 'openstates', value: hunley.id });
  });

  it('maps every real current House seat to IN-HD-<number> and every Senate seat to IN-SD-<number>', () => {
    let houseSeats = 0;
    let senateSeats = 0;
    for (const person of recordedCurrentPeople()) {
      if (!holdsLegislativeSeat(person)) {
        continue;
      }
      const mapped = mapPerson(person, 'current');
      if (mapped.kind !== 'legislator' || mapped.draft.seat === null) {
        continue;
      }
      const { chamber, districtCode } = mapped.draft.seat;
      const districtNumber = Number(person.current_role?.district);
      expect(districtCode).toBe(formatIndianaStateDistrictCode(chamber, districtNumber));
      if (chamber === 'house') {
        expect(districtCode).toMatch(/^IN-HD-\d{2,3}$/);
        houseSeats += 1;
      } else {
        expect(districtCode).toMatch(/^IN-SD-\d{2}$/);
        senateSeats += 1;
      }
    }
    // The design's completeness gate expects close to the full 150-seat roster.
    expect(houseSeats).toBeGreaterThan(90);
    expect(senateSeats).toBeGreaterThan(45);
  });

  it('skips executive / non-chamber roles from the current roster rather than mapping them as legislators', () => {
    const nonLegislative = recordedCurrentPeople().filter(
      (person) => !holdsLegislativeSeat(person),
    );
    expect(nonLegislative.length).toBeGreaterThan(0);
    for (const person of nonLegislative) {
      const mapped = mapPerson(person, 'current');
      expect(mapped).toEqual({
        kind: 'skipped',
        personId: person.id,
        reason: 'non-legislative-role',
      });
    }
  });

  it("maps a person hydrated by id ('referenced') as inactive with no seat, regardless of current_role", () => {
    const hunley = findByName('Andrea Hunley');
    const mapped = mapPerson(hunley, 'referenced');

    expect(mapped.kind).toBe('legislator');
    if (mapped.kind !== 'legislator') {
      return;
    }
    expect(mapped.draft.row.isActive).toBe(false);
    expect(mapped.draft.seat).toBeNull();
  });

  it('never deletes: a referenced mapping still carries the full row plus other_names, never a tombstone', () => {
    const hunley = findByName('Andrea Hunley');
    const mapped = mapPerson(hunley, 'referenced');
    expect(mapped.kind).toBe('legislator');
    if (mapped.kind !== 'legislator') {
      return;
    }
    expect(mapped.draft.row.displayName).toBe(hunley.name);
    expect(mapped.draft.otherNames.length).toBeGreaterThan(0);
  });

  it('chooseWebsiteUrl prefers the most recent iga.in.gov legislator page over other links', () => {
    const url = chooseWebsiteUrl([
      { url: 'https://iga.in.gov/legislative/2019/legislators/legislator_beau_baird_1/' },
      { url: 'https://iga.in.gov/legislative/2026/legislators/legislator_beau_baird_1/' },
      { url: 'https://caucus.example/beau-baird' },
    ]);
    expect(url).toBe('https://iga.in.gov/legislative/2026/legislators/legislator_beau_baird_1/');
  });

  it('chooseWebsiteUrl falls back to the first usable http(s) link when no iga.in.gov page exists', () => {
    const url = chooseWebsiteUrl([
      { url: 'not a url at all' },
      { url: 'https://caucus.example/member' },
    ]);
    expect(url).toBe('https://caucus.example/member');
  });

  it('chooseWebsiteUrl returns null when no link is usable', () => {
    expect(chooseWebsiteUrl([])).toBeNull();
    expect(chooseWebsiteUrl([{ url: 'garbage' }])).toBeNull();
  });

  it('an unusable district string produces the unusable-district issue and a null seat rather than a thrown error', () => {
    const template = findByName('Andrea Hunley');
    const currentRole = template.current_role;
    if (currentRole === null || currentRole === undefined) {
      throw new Error('Fixture assumption broken: Andrea Hunley has no current_role');
    }
    const withBadDistrict: OpenStatesPersonDto = {
      ...template,
      current_role: { ...currentRole, district: 'At-Large' },
    };
    const mapped = mapPerson(withBadDistrict, 'current');
    expect(mapped.kind).toBe('legislator');
    if (mapped.kind !== 'legislator') {
      return;
    }
    expect(mapped.draft.seat).toBeNull();
    expect(mapped.draft.issues).toContainEqual(
      expect.objectContaining({ kind: 'unusable-district' }),
    );
  });
});
