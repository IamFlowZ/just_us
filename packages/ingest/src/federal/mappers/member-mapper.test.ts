import { describe, expect, it } from 'vitest';
import { SourceDataError } from '../../common/errors.js';
import { memberUrl } from '../congress-gov/congress-gov-urls.js';
import { type MemberDetail, memberDetailSchema } from '../congress-gov/schemas/members.js';
import { readJsonFixture } from '../testing/federal-fixtures.js';
import { mapMember } from './member-mapper.js';

const DELEGATION = [
  { bioguideId: 'M001214', slug: 'frank-j-mrvan', party: 'Democratic', district: 'IN-CD-01' },
  { bioguideId: 'Y000067', slug: 'rudy-yakym-iii', party: 'Republican', district: 'IN-CD-02' },
  { bioguideId: 'S001188', slug: 'marlin-a-stutzman', party: 'Republican', district: 'IN-CD-03' },
  { bioguideId: 'B001307', slug: 'james-r-baird', party: 'Republican', district: 'IN-CD-04' },
  { bioguideId: 'S000929', slug: 'victoria-spartz', party: 'Republican', district: 'IN-CD-05' },
  { bioguideId: 'S001229', slug: 'jefferson-shreve', party: 'Republican', district: 'IN-CD-06' },
  { bioguideId: 'C001072', slug: 'andre-carson', party: 'Democratic', district: 'IN-CD-07' },
  { bioguideId: 'M001233', slug: 'mark-b-messmer', party: 'Republican', district: 'IN-CD-08' },
  { bioguideId: 'H001093', slug: 'erin-houchin', party: 'Republican', district: 'IN-CD-09' },
  { bioguideId: 'Y000064', slug: 'todd-young', party: 'Republican', district: 'IN-US-SEN' },
  { bioguideId: 'B001299', slug: 'jim-banks', party: 'Republican', district: 'IN-US-SEN' },
] as const;

async function detailOf(bioguideId: string): Promise<MemberDetail> {
  return (await readJsonFixture(memberUrl(bioguideId), memberDetailSchema)).value.member;
}

describe('mapMember over the 11 recorded members', () => {
  it.each(DELEGATION)('$bioguideId', async ({ bioguideId, slug, party, district }) => {
    const detail = await detailOf(bioguideId);
    const mapped = mapMember(detail, { congress: 119, stateCode: 'IN' });
    expect(mapped.bioguideId).toBe(bioguideId);
    expect(mapped.slugCandidate).toBe(slug);
    expect(mapped.identifiers).toEqual([{ scheme: 'bioguide', value: bioguideId }]);
    expect(mapped.legislator).toMatchObject({
      level: 'federal',
      source: 'congress_gov',
      sourceId: bioguideId,
      displayName: detail.directOrderName,
      givenName: detail.firstName,
      familyName: detail.lastName,
      party,
      isActive: true,
      sourceUrl: `https://api.congress.gov/v3/member/${bioguideId}`,
      sourceUpdatedAt: new Date(detail.updateDate),
    });
    expect(mapped.legislator.imageUrl).toMatch(/^https:\/\/www\.congress\.gov\/img\/member\//);
    expect(mapped.legislator.websiteUrl).toMatch(/^https:\/\/.+\.(house|senate)\.gov/);
    expect(mapped.terms).toEqual([
      {
        chamber: district === 'IN-US-SEN' ? 'senate' : 'house',
        party,
        startOn: '2025-01-03',
        endOn: null,
        sourceRef: 'congress:119',
        districtCode: district,
      },
    ]);
  });

  it('covers all nine districts and both senators', async () => {
    const codes = await Promise.all(
      DELEGATION.map(
        async ({ bioguideId }) =>
          mapMember(await detailOf(bioguideId), { congress: 119, stateCode: 'IN' }).terms[0]
            ?.districtCode,
      ),
    );
    expect(new Set(codes).size).toBe(10);
  });

  it('maps an earlier congress with an inclusive end date', async () => {
    const baird = await detailOf('B001307');
    expect(mapMember(baird, { congress: 118, stateCode: 'IN' }).terms).toEqual([
      expect.objectContaining({
        startOn: '2023-01-03',
        endOn: '2025-01-02',
        sourceRef: 'congress:118',
        districtCode: 'IN-CD-04',
      }),
    ]);
  });

  it('leaves end_on null without an end year even for a former member (deactivation closes it)', async () => {
    const baird = await detailOf('B001307');
    const mapped = mapMember(
      { ...baird, currentMember: false },
      { congress: 119, stateCode: 'IN' },
    );
    expect(mapped.legislator.isActive).toBe(false);
    expect(mapped.terms[0]?.endOn).toBeNull();
  });

  it('fails the member on a House term with district 0 or no Indiana term', async () => {
    const baird = await detailOf('B001307');
    const atLarge = {
      ...baird,
      terms: baird.terms.map((term) => (term.congress === 119 ? { ...term, district: 0 } : term)),
    };
    expect(() => mapMember(atLarge, { congress: 119, stateCode: 'IN' })).toThrow(SourceDataError);
    expect(() => mapMember(baird, { congress: 119, stateCode: 'OH' })).toThrow(
      /no OH term in the 119 congress/,
    );
    const unknownChamber = {
      ...baird,
      terms: baird.terms.map((term) =>
        term.congress === 119 ? { ...term, chamber: 'Territorial Assembly' } : term,
      ),
    };
    expect(() => mapMember(unknownChamber, { congress: 119, stateCode: 'IN' })).toThrow(
      /unknown chamber/,
    );
  });

  it('uses the party in force when a term started', async () => {
    const baird = await detailOf('B001307');
    const switched = {
      ...baird,
      partyHistory: [
        { partyName: 'Republican', partyAbbreviation: 'R', startYear: 2019, endYear: 2024 },
        { partyName: 'Independent', partyAbbreviation: 'I', startYear: 2025 },
      ],
    };
    const mapped = mapMember(switched, { congress: 119, stateCode: 'IN' });
    expect(mapped.legislator.party).toBe('Independent');
    expect(mapped.terms[0]?.party).toBe('Independent');
    expect(mapMember(switched, { congress: 118, stateCode: 'IN' }).terms[0]?.party).toBe(
      'Republican',
    );
  });
});
