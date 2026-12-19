import { describe, expect, it } from 'vitest';
import { loadStoredJson } from '../../testing/read-model-fixtures.js';
import { WEB_ERROR_CODES, WebStoredDataInvalidError } from '../errors.js';
import { parseFederalCosponsorCount, parseFederalSponsor } from './federal-bill-sponsor.js';

const recorded = loadStoredJson('bill-raw-sponsors.json', 'sponsors');

function recordedEntry(slug: string): { readonly sponsor: unknown; readonly cosponsors: unknown } {
  const entry = recorded[slug] as { sponsor: unknown; cosponsors: unknown } | undefined;
  if (entry === undefined) {
    throw new Error(`no recorded sponsor for ${slug}`);
  }
  return entry;
}

function recordedWith(why: string): readonly [string, { sponsor: unknown; cosponsors: unknown }] {
  const found = Object.entries(recorded).find(
    ([, value]) => (value as { why: string }).why === why,
  );
  if (found === undefined) {
    throw new Error(`no recorded sponsor picked for ${why}`);
  }
  return found as [string, { sponsor: unknown; cosponsors: unknown }];
}

describe('parseFederalSponsor on recorded raw sponsors', () => {
  it('reads a House member with a district and middle name (hr-1-119)', () => {
    expect(
      parseFederalSponsor(recordedEntry('hr-1-119').sponsor, {
        billSlug: 'hr-1-119',
        billChamber: 'house',
        legislatorSlug: null,
      }),
    ).toEqual({
      bioguideId: 'A000375',
      firstName: 'Jodey',
      middleName: 'C.',
      lastName: 'Arrington',
      partyCode: 'R',
      stateCode: 'TX',
      district: 19,
      isHouseMember: true,
      legislatorSlug: null,
    });
  });

  it('reads a senator without a district or middle name (s-68-119)', () => {
    const sponsor = parseFederalSponsor(recordedEntry('s-68-119').sponsor, {
      billSlug: 's-68-119',
      billChamber: 'senate',
      legislatorSlug: null,
    });
    expect(sponsor).toMatchObject({ lastName: 'Ernst', district: null, middleName: null });
    expect(sponsor.isHouseMember).toBe(false);
  });

  it('reads another middle-name sponsor and a party I sponsor', () => {
    const [middleSlug, middle] = recordedWith('middle-name');
    expect(
      parseFederalSponsor(middle.sponsor, {
        billSlug: middleSlug,
        billChamber: 'house',
        legislatorSlug: null,
      }).middleName,
    ).not.toBeNull();
    const [independentSlug, independent] = recordedWith('party-i');
    expect(
      parseFederalSponsor(independent.sponsor, {
        billSlug: independentSlug,
        billChamber: 'senate',
        legislatorSlug: null,
      }).partyCode,
    ).toBe('I');
  });

  it('carries our legislator slug when the bioguide id is one of ours', () => {
    const [slug, entry] = recordedWith('indiana-member');
    expect(
      parseFederalSponsor(entry.sponsor, {
        billSlug: slug,
        billChamber: 'house',
        legislatorSlug: 'andre-carson',
      }).legislatorSlug,
    ).toBe('andre-carson');
  });

  it('throws WEB_STORED_DATA_INVALID naming the bill when bioguideId is missing, without the payload', () => {
    const { bioguideId: _dropped, ...withoutId } = recordedEntry('hr-845-119').sponsor as Record<
      string,
      unknown
    >;
    const parse = () =>
      parseFederalSponsor(withoutId, {
        billSlug: 'hr-845-119',
        billChamber: 'house',
        legislatorSlug: null,
      });
    expect(parse).toThrow(WebStoredDataInvalidError);
    try {
      parse();
    } catch (error) {
      const stored = error as WebStoredDataInvalidError;
      expect(stored.code).toBe(WEB_ERROR_CODES.WEB_STORED_DATA_INVALID);
      expect(stored.location).toEqual({
        table: 'bills',
        naturalKey: 'hr-845-119',
        column: "raw->'sponsors'->0",
      });
      expect(stored.message).toContain('bioguideId');
      expect(stored.message).not.toContain('Boebert');
    }
  });

  it('throws on a federal bill with no sponsor at all', () => {
    expect(() =>
      parseFederalSponsor(null, {
        billSlug: 'hr-1-119',
        billChamber: 'house',
        legislatorSlug: null,
      }),
    ).toThrow(WebStoredDataInvalidError);
  });
});

describe('parseFederalCosponsorCount', () => {
  it('reads the recorded count (hr-845-119: 37)', () => {
    expect(parseFederalCosponsorCount(recordedEntry('hr-845-119').cosponsors, 'hr-845-119')).toBe(
      37,
    );
  });

  it('is 0 when the key is absent (hr-1-119)', () => {
    expect(recordedEntry('hr-1-119').cosponsors).toBeNull();
    expect(parseFederalCosponsorCount(null, 'hr-1-119')).toBe(0);
  });

  it('throws on a negative or missing count', () => {
    expect(() => parseFederalCosponsorCount({ count: -1 }, 'hr-1-119')).toThrow(
      WebStoredDataInvalidError,
    );
    expect(() => parseFederalCosponsorCount({ url: 'x' }, 'hr-1-119')).toThrow(
      WebStoredDataInvalidError,
    );
  });
});
