import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { recordedExchangeSchema } from '@just-us/shared';
import { describe, expect, it } from 'vitest';
import { type BillCosponsor, billCosponsorsPageSchema } from '../congress-gov/schemas/bills.js';
import { CONGRESS_GOV_FIXTURES_DIRECTORY } from '../testing/federal-fixtures.js';
import {
  bioguideIdOfSponsorshipKey,
  sponsorshipSourceKey,
  UNDATED_COSPONSORSHIP,
} from './sponsorship-keys.js';

/** Bills with a recorded `/cosponsors` list (2026-09-27): the uniqueness check must not be vacuous. */
const MINIMUM_RECORDED_COSPONSOR_LISTS = 10;

/**
 * Every recorded `/cosponsors` list, all pages of one list together, by bill path and page size
 * (H.R. 5103's list is recorded twice: whole, and as two pages of 2 for the pagination tests).
 */
async function recordedCosponsorLists(): Promise<ReadonlyMap<string, readonly BillCosponsor[]>> {
  const names = (await readdir(CONGRESS_GOV_FIXTURES_DIRECTORY))
    .filter((name) => name.includes('-cosponsors.'))
    .toSorted();
  const pages = await Promise.all(
    names.map(async (name) => {
      const exchange = recordedExchangeSchema.parse(
        JSON.parse(await readFile(join(CONGRESS_GOV_FIXTURES_DIRECTORY, name), 'utf8')),
      );
      const url = new URL(exchange.request.url);
      return {
        list: `${url.pathname} limit=${url.searchParams.get('limit') ?? '?'}`,
        cosponsors: billCosponsorsPageSchema.parse(JSON.parse(exchange.response.body)).cosponsors,
      };
    }),
  );
  const listNames = [...new Set(pages.map((page) => page.list))];
  return new Map(
    listNames.map((list) => [
      list,
      pages.filter((page) => page.list === list).flatMap((page) => page.cosponsors),
    ]),
  );
}

describe('sponsorshipSourceKey', () => {
  it('keys a sponsor by person alone', () => {
    expect(sponsorshipSourceKey({ role: 'sponsor', bioguideId: 'B001299' })).toBe(
      'sponsor:B001299',
    );
  });

  it('keys a cosponsor by person and sponsorship date, so a rejoin never re-keys the first entry', () => {
    const withdrawn = sponsorshipSourceKey({
      role: 'cosponsor',
      bioguideId: 'M001233',
      sponsoredOn: '2026-06-30',
    });
    const rejoined = sponsorshipSourceKey({
      role: 'cosponsor',
      bioguideId: 'M001233',
      sponsoredOn: '2026-08-01',
    });
    expect([withdrawn, rejoined]).toEqual([
      'cosponsor:M001233:2026-06-30',
      'cosponsor:M001233:2026-08-01',
    ]);
  });

  it('keys a cosponsor discovery could not date yet as undated', () => {
    expect(UNDATED_COSPONSORSHIP).toBe('undated');
    expect(
      sponsorshipSourceKey({ role: 'cosponsor', bioguideId: 'B001307', sponsoredOn: null }),
    ).toBe('cosponsor:B001307:undated');
  });

  it('reads the bioguide id back out of either shape', () => {
    expect(bioguideIdOfSponsorshipKey('sponsor:B001299')).toBe('B001299');
    expect(bioguideIdOfSponsorshipKey('cosponsor:B001307:2025-01-05')).toBe('B001307');
  });

  it('keys every cosponsor of every recorded /cosponsors list uniquely', async () => {
    const lists = await recordedCosponsorLists();
    expect(lists.size).toBeGreaterThanOrEqual(MINIMUM_RECORDED_COSPONSOR_LISTS);
    for (const [list, cosponsors] of lists) {
      const keys = cosponsors.map((cosponsor) =>
        sponsorshipSourceKey({
          role: 'cosponsor',
          bioguideId: cosponsor.bioguideId,
          sponsoredOn: cosponsor.sponsorshipDate,
        }),
      );
      expect(keys.length, list).toBeGreaterThan(0);
      expect(new Set(keys).size, list).toBe(keys.length);
    }
  });
});
