/**
 * Acceptance tests for `mapMember` (AC1), independent of the implementer's own tests: constructed
 * `MemberDetail` objects (the shape zod hands the mapper after parsing), exercising the term-date
 * convention of docs/design/schema.md and the invariants the mapper enforces on top of the schema.
 */
import { describe, expect, it } from 'vitest';
import { SourceDataError } from '../../common/errors.js';
import type {
  MemberDetail,
  MemberTerm,
  PartyHistoryEntry,
} from '../congress-gov/schemas/members.js';
import { mapMember } from './member-mapper.js';

function term(overrides: Partial<MemberTerm> = {}): MemberTerm {
  return {
    chamber: 'House of Representatives',
    congress: 119,
    stateCode: 'IN',
    district: 4,
    startYear: 2025,
    endYear: null,
    memberType: 'Representative',
    ...overrides,
  };
}

function detail(overrides: Partial<MemberDetail> = {}): MemberDetail {
  return {
    bioguideId: 'B001307',
    currentMember: true,
    directOrderName: 'Jim Baird',
    firstName: 'Jim',
    lastName: 'Baird',
    officialWebsiteUrl: 'https://baird.house.gov',
    depiction: { imageUrl: 'https://example.com/baird.jpg', attribution: null },
    partyHistory: [
      { partyName: 'Republican', partyAbbreviation: 'R', startYear: 2019, endYear: null },
    ],
    terms: [term()],
    updateDate: '2026-09-01T00:00:00Z',
    ...overrides,
  };
}

const CONTEXT = { congress: 119, stateCode: 'IN' };

function expectSourceDataError(run: () => unknown, expected: { readonly key: string }): void {
  let caught: unknown;
  try {
    run();
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(SourceDataError);
  expect(caught).toMatchObject({ source: 'congress.gov', entity: 'member', key: expected.key });
}

describe('mapMember: the happy path', () => {
  it('maps a House member: legislator fields, one bioguide identifier, one term with a CD district', () => {
    const source = detail();
    const mapped = mapMember(source, CONTEXT);
    expect(mapped.bioguideId).toBe('B001307');
    expect(mapped.slugCandidate).toBe('jim-baird');
    expect(mapped.identifiers).toEqual([{ scheme: 'bioguide', value: 'B001307' }]);
    expect(mapped.legislator).toMatchObject({
      level: 'federal',
      source: 'congress_gov',
      sourceId: 'B001307',
      displayName: 'Jim Baird',
      givenName: 'Jim',
      familyName: 'Baird',
      party: 'Republican',
      imageUrl: 'https://example.com/baird.jpg',
      websiteUrl: 'https://baird.house.gov',
      isActive: true,
      sourceUrl: 'https://api.congress.gov/v3/member/B001307',
    });
    expect(mapped.legislator.sourceUpdatedAt).toEqual(new Date('2026-09-01T00:00:00Z'));
    expect(mapped.legislator.raw).toBe(source);
    expect(mapped.terms).toEqual([
      {
        chamber: 'house',
        party: 'Republican',
        startOn: '2025-01-03',
        endOn: null,
        sourceRef: 'congress:119',
        districtCode: 'IN-CD-04',
      },
    ]);
  });

  it('maps a senator to the statewide seat, ignoring any district field', () => {
    const mapped = mapMember(
      detail({
        bioguideId: 'B001299',
        directOrderName: 'Jim Banks',
        terms: [term({ chamber: 'Senate', memberType: 'Senator', district: null })],
      }),
      CONTEXT,
    );
    expect(mapped.terms).toEqual([
      expect.objectContaining({ chamber: 'senate', districtCode: 'IN-US-SEN' }),
    ]);
  });

  it('deduplicates two source rows for the same seat and start (the natural key of terms)', () => {
    const mapped = mapMember(
      detail({ terms: [term(), term({ memberType: 'Representative-Elect' })] }),
      CONTEXT,
    );
    expect(mapped.terms).toHaveLength(1);
  });

  it('closes every earlier congress-119 term except the one with the latest start year', () => {
    const mapped = mapMember(
      detail({
        currentMember: true,
        terms: [
          term({ district: 4, startYear: 2025, endYear: 2026 }),
          term({ district: 7, startYear: 2026, endYear: null }),
        ],
      }),
      CONTEXT,
    );
    const byDistrict = new Map(mapped.terms.map((t) => [t.districtCode, t]));
    expect(byDistrict.get('IN-CD-04')?.endOn).toBe('2026-01-02');
    expect(byDistrict.get('IN-CD-07')?.endOn).toBeNull();
  });
});

describe('mapMember: party resolution', () => {
  it('uses the party in force at the term’s start year, not the member-level current party', () => {
    const mapped = mapMember(
      detail({
        partyHistory: [
          { partyName: 'Democratic', partyAbbreviation: 'D', startYear: 2019, endYear: 2023 },
          { partyName: 'Republican', partyAbbreviation: 'R', startYear: 2023, endYear: null },
        ],
        terms: [term({ startYear: 2025 })],
      }),
      CONTEXT,
    );
    expect(mapped.terms[0]?.party).toBe('Republican');
    expect(mapped.legislator.party).toBe('Republican');
  });

  it('falls back to the latest party on record when none covers the term’s start year', () => {
    const mapped = mapMember(
      detail({
        partyHistory: [{ partyName: 'Democratic', startYear: 2010, endYear: 2015 }],
        terms: [term({ startYear: 2025 })],
      }),
      CONTEXT,
    );
    expect(mapped.terms[0]?.party).toBe('Democratic');
  });
});

describe('mapMember: adversarial payloads (a member whose terms lack a usable district)', () => {
  it.each([
    ['null', null],
    ['0 (not a valid House district number)', 0],
  ] as const)('throws SourceDataError when the House district is %s', (_label, district) => {
    expectSourceDataError(() => mapMember(detail({ terms: [term({ district })] }), CONTEXT), {
      key: 'B001307',
    });
  });

  it('throws SourceDataError when no term matches the requested congress and state', () => {
    expectSourceDataError(() => mapMember(detail({ terms: [term({ congress: 118 })] }), CONTEXT), {
      key: 'B001307',
    });
    expectSourceDataError(
      () => mapMember(detail({ terms: [term({ stateCode: 'OH' })] }), CONTEXT),
      { key: 'B001307' },
    );
  });

  it('throws SourceDataError for an unrecognised chamber name', () => {
    expectSourceDataError(
      () =>
        mapMember(
          detail({
            terms: [term({ chamber: 'Territorial Delegate' as unknown as MemberTerm['chamber'] })],
          }),
          CONTEXT,
        ),
      { key: 'B001307' },
    );
  });
});

describe('mapMember: name and image edge cases', () => {
  it('handles a missing depiction, website, and given/family name without crashing', () => {
    const mapped = mapMember(
      detail({ firstName: null, lastName: null, officialWebsiteUrl: null, depiction: null }),
      CONTEXT,
    );
    expect(mapped.legislator).toMatchObject({
      givenName: null,
      familyName: null,
      websiteUrl: null,
      imageUrl: null,
    });
  });

  it('slugifies a name with a diacritic (NFKD, combining marks stripped)', () => {
    const mapped = mapMember(detail({ directOrderName: 'André Carson' }), CONTEXT);
    expect(mapped.slugCandidate).toBe('andre-carson');
  });

  it('normalises an empty party history entry list to a null party rather than throwing', () => {
    const mapped = mapMember(detail({ partyHistory: [] as PartyHistoryEntry[] }), CONTEXT);
    expect(mapped.legislator.party).toBeNull();
    expect(mapped.terms[0]?.party).toBeNull();
  });
});
