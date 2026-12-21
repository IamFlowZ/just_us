import { describe, expect, it } from 'vitest';
import type { OpenStatesPersonDto } from '../client/dtos.js';
import {
  RECORDED_FORMER_MEMBER_ID,
  recordedCurrentPeople,
  recordedReferencedPeople,
} from '../test-support/recorded-fixtures.js';
import { chooseWebsiteUrl, holdsLegislativeSeat, mapPerson } from './map-person.js';

const HUNLEY_ID = 'ocd-person/f22b3c5a-950d-4e0c-83c8-bf9a7c005c73';
/**
 * Recorded Hunley's first link glues two URLs together; it was always skipped for the next link,
 * and since M2-18 the skip is reported (scheme and host only).
 */
const HUNLEY_GLUED_HOMEPAGE_ISSUE = {
  kind: 'rejected-url',
  detail: 'legislator.website_url glued-urls https://indianasenatedemocrats.orghttps',
} as const;

function recordedPerson(name: string): OpenStatesPersonDto {
  const person = recordedCurrentPeople().find((candidate) => candidate.name === name);
  if (person === undefined) {
    throw new Error(`No recorded person ${name}`);
  }
  return person;
}

function draftOf(person: OpenStatesPersonDto, mode: 'current' | 'referenced' = 'current') {
  const mapped = mapPerson(person, mode);
  if (mapped.kind !== 'legislator') {
    throw new Error(`${person.name} was skipped`);
  }
  return mapped.draft;
}

describe('mapPerson (current roster)', () => {
  it('maps Andrea Hunley (SD 46) to a legislator row, identifier and seat', () => {
    const hunley = recordedPerson('Andrea Hunley');
    const draft = draftOf(hunley);
    expect(draft.row).toMatchObject({
      level: 'state',
      source: 'openstates',
      sourceId: HUNLEY_ID,
      displayName: 'Andrea Hunley',
      givenName: 'Andrea',
      familyName: 'Hunley',
      party: 'Democratic',
      email: 's46@iga.in.gov',
      isActive: true,
      sourceUrl: 'https://openstates.org/person/andrea-hunley-7Mxtv0SoNCfw4oTs06GAtP/',
      imageUrl: hunley.image,
    });
    expect(draft.row.sourceUpdatedAt).toEqual(new Date('2026-01-31T00:41:38.808Z'));
    expect(draft.row.raw).toBe(hunley);
    expect(draft.baseSlug).toBe('andrea-hunley');
    expect(draft.identifiers).toEqual([{ scheme: 'openstates', value: HUNLEY_ID }]);
    expect(draft.seat).toEqual({ chamber: 'senate', districtCode: 'IN-SD-46' });
    expect(draft.otherNames).toEqual(['A. Hunley', 'A.M. Hunley', 'Hunley, A.']);
    expect(draft.issues).toEqual([HUNLEY_GLUED_HOMEPAGE_ISSUE]);
  });

  it('maps a House member to an IN-HD code (Beau Baird, district 44)', () => {
    expect(draftOf(recordedPerson('Beau Baird')).seat).toEqual({
      chamber: 'house',
      districtCode: 'IN-HD-44',
    });
  });

  it('maps all 150 recorded legislators with a usable seat, a recognised party and no issue but Hunley’s glued link', () => {
    const drafts = recordedCurrentPeople().flatMap((person) => {
      const mapped = mapPerson(person, 'current');
      return mapped.kind === 'legislator' ? [mapped.draft] : [];
    });
    expect(drafts).toHaveLength(150);
    expect(drafts.flatMap((draft) => draft.issues)).toEqual([HUNLEY_GLUED_HOMEPAGE_ISSUE]);
    const codes = drafts.map((draft) => draft.seat?.districtCode);
    expect(new Set(codes).size).toBe(150);
    expect(codes.filter((code) => code?.startsWith('IN-SD-'))).toHaveLength(50);
  });

  it.each(['Diego Morales', 'Micah Beckwith', 'Todd Rokita'])(
    'skips the executive officer %s',
    (name) => {
      const person = recordedPerson(name);
      expect(holdsLegislativeSeat(person)).toBe(false);
      expect(mapPerson(person, 'current')).toEqual({
        kind: 'skipped',
        personId: person.id,
        reason: 'non-legislative-role',
      });
    },
  );

  it('keeps a person whose district does not parse, without a seat and with an issue (synthetic: SD 51)', () => {
    const hunley = recordedPerson('Andrea Hunley');
    const role = hunley.current_role;
    if (role === null || role === undefined) {
      throw new Error('fixture lost current_role');
    }
    const draft = draftOf({ ...hunley, current_role: { ...role, district: '51' } });
    expect(draft.seat).toBeNull();
    expect(draft.issues).toEqual([
      {
        kind: 'unusable-district',
        detail: `${HUNLEY_ID}: district 51 is outside the senate's 1–50`,
      },
      HUNLEY_GLUED_HOMEPAGE_ISSUE,
    ]);
  });

  it('passes an unrecognised party through with an issue, and blank strings become null (synthetic)', () => {
    const hunley = recordedPerson('Andrea Hunley');
    const draft = draftOf({ ...hunley, party: 'Green', given_name: '', email: ' ' });
    expect(draft.row).toMatchObject({ party: 'Green', givenName: null, email: null });
    expect(draft.issues).toEqual([
      { kind: 'unrecognized-party', detail: `${HUNLEY_ID}: Green` },
      HUNLEY_GLUED_HOMEPAGE_ISSUE,
    ]);
  });
});

describe('mapPerson (referenced former member)', () => {
  it('maps Andy Zay, fetched by id, as inactive and seatless', () => {
    const [zay] = recordedReferencedPeople();
    if (zay === undefined) {
      throw new Error('fixture lost Andy Zay');
    }
    const draft = draftOf(zay, 'referenced');
    expect(draft.row).toMatchObject({
      sourceId: RECORDED_FORMER_MEMBER_ID,
      displayName: 'Andy Zay',
      isActive: false,
      party: 'Republican',
    });
    expect(draft.seat).toBeNull();
    expect(draft.otherNames).toEqual(['A. Zay', 'A.R. Zay', 'Zay, A.']);
  });

  it('never gives a referenced person a seat, even a current legislator', () => {
    expect(draftOf(recordedPerson('Andrea Hunley'), 'referenced')).toMatchObject({
      seat: null,
      row: { isActive: false },
    });
  });
});

describe('website choice', () => {
  it('prefers the IGA legislator page of the latest session year (Beau Baird: 2019, 2021, 2024, 2026)', () => {
    expect(draftOf(recordedPerson('Beau Baird')).row.websiteUrl).toBe(
      'https://iga.in.gov/legislative/2026/legislators/legislator_beau_baird_1/',
    );
  });

  it('prefers an IGA page even when it is not first (Andy Zay)', () => {
    const [zay] = recordedReferencedPeople();
    expect(zay === undefined ? null : draftOf(zay, 'referenced').row.websiteUrl).toBe(
      'https://iga.in.gov/legislative/2022/legislators/legislator_andy_zay_1/',
    );
  });

  it("skips Andrea Hunley's malformed caucus link for her first valid one", () => {
    // Upstream: 'https://indianasenatedemocrats.orghttps://www.indianasenatedemocrats.org/s46'.
    expect(draftOf(recordedPerson('Andrea Hunley')).row.websiteUrl).toBe(
      'https://indianasenatedemocrats.org/senators/s46/',
    );
  });

  it('falls back to the first link without an IGA page (Scott Alexander)', () => {
    expect(draftOf(recordedPerson('Scott Alexander')).row.websiteUrl).toBe(
      'https://www.indianasenaterepublicans.com/alexander',
    );
  });

  it('is null without a usable link', () => {
    expect(chooseWebsiteUrl([])).toBeNull();
    expect(chooseWebsiteUrl([{ url: 'mailto:s46@iga.in.gov' }, { url: 'not a url' }])).toBeNull();
  });
});
