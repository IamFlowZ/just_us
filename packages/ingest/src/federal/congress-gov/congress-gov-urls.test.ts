import { describe, expect, it } from 'vitest';
import {
  billSubresourceUrl,
  billUrl,
  CONGRESS_GOV_PAGE_SIZE,
  formatApiDateTime,
  houseVoteMembersUrl,
  houseVotesUrl,
  memberLegislationUrl,
  memberUrl,
  stateMembersUrl,
  updatedBillsUrl,
} from './congress-gov-urls.js';

const PAGE = { offset: 0, limit: CONGRESS_GOV_PAGE_SIZE };
const HR1 = { congress: 119, type: 'hr', number: 1 } as const;

const ALL_URLS: readonly URL[] = [
  stateMembersUrl(119, 'IN', PAGE),
  memberUrl('B001299'),
  memberLegislationUrl('B001299', 'sponsored', PAGE),
  memberLegislationUrl('B001299', 'cosponsored', PAGE),
  updatedBillsUrl(
    119,
    { from: new Date('2026-09-24T00:00:00Z'), to: new Date('2026-09-26T12:00:00Z') },
    PAGE,
  ),
  billUrl(HR1),
  billSubresourceUrl(HR1, 'cosponsors', PAGE),
  billSubresourceUrl(HR1, 'actions', PAGE),
  billSubresourceUrl(HR1, 'text', PAGE),
  billSubresourceUrl(HR1, 'summaries', PAGE),
  houseVotesUrl(119, 2, PAGE),
  houseVoteMembersUrl(119, 2, 100),
];

describe('Congress.gov URL builders', () => {
  it('pins the page size at the documented maximum', () => {
    expect(CONGRESS_GOV_PAGE_SIZE).toBe(250);
  });

  it.each(ALL_URLS.map((url) => [url.pathname, url] as const))(
    '%s ends with format=json and has no key',
    (_path, url) => {
      const names = [...url.searchParams.keys()];
      expect(names.at(-1)).toBe('format');
      expect(url.searchParams.get('format')).toBe('json');
      expect(names.some((name) => name.toLowerCase().includes('key'))).toBe(false);
      expect(url.origin).toBe('https://api.congress.gov');
    },
  );

  it('builds exact hrefs (fixture names hash them)', () => {
    expect(stateMembersUrl(119, 'IN', PAGE).href).toBe(
      'https://api.congress.gov/v3/member/congress/119/IN?currentMember=true&offset=0&limit=250&format=json',
    );
    expect(memberUrl('B001299').href).toBe(
      'https://api.congress.gov/v3/member/B001299?format=json',
    );
    expect(memberLegislationUrl('B001307', 'cosponsored', { offset: 250, limit: 250 }).href).toBe(
      'https://api.congress.gov/v3/member/B001307/cosponsored-legislation?offset=250&limit=250&format=json',
    );
    expect(
      updatedBillsUrl(
        119,
        { from: new Date('2026-09-24T00:00:00Z'), to: new Date('2026-09-26T12:00:00.123Z') },
        PAGE,
      ).href,
    ).toBe(
      // URLSearchParams percent-encodes ':' in the filter instants; the API decodes it.
      'https://api.congress.gov/v3/bill/119?fromDateTime=2026-09-24T00%3A00%3A00Z&toDateTime=2026-09-26T12%3A00%3A00Z&sort=updateDate+desc&offset=0&limit=250&format=json',
    );
    expect(billUrl(HR1).href).toBe('https://api.congress.gov/v3/bill/119/hr/1?format=json');
    expect(billSubresourceUrl(HR1, 'text', { offset: 2, limit: 2 }).href).toBe(
      'https://api.congress.gov/v3/bill/119/hr/1/text?offset=2&limit=2&format=json',
    );
    expect(houseVotesUrl(119, 2, PAGE).href).toBe(
      'https://api.congress.gov/v3/house-vote/119/2?offset=0&limit=250&format=json',
    );
    expect(houseVoteMembersUrl(119, 2, 100).href).toBe(
      'https://api.congress.gov/v3/house-vote/119/2/100/members?format=json',
    );
  });

  it('formats filter instants without milliseconds', () => {
    expect(formatApiDateTime(new Date('2026-09-24T00:00:00.999Z'))).toBe('2026-09-24T00:00:00Z');
    expect(() => formatApiDateTime(new Date('nope'))).toThrow(RangeError);
  });

  it('rejects impossible pages', () => {
    expect(() => houseVotesUrl(119, 2, { offset: -1, limit: 250 })).toThrow(RangeError);
    expect(() => houseVotesUrl(119, 2, { offset: 0, limit: 0 })).toThrow(RangeError);
  });
});
