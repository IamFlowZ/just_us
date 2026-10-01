/**
 * Acceptance tests for discovery (AC2, AC3), independent of the implementer's own tests. The
 * highest-value case here is the implementation's documented deviation from the naive reading of the
 * API: in a *cosponsored* listing, `introducedDate` is the member's cosponsorship date, not the
 * bill's introduction date, and `mapPartialBill` must never leak it into `bills.introduced_on`.
 */
import { describe, expect, it } from 'vitest';
import type { BillCosponsor } from '../congress-gov/schemas/bills.js';
import type { MemberLegislationItem } from '../congress-gov/schemas/member-legislation.js';
import {
  classifyListing,
  type DiscoveredBill,
  groupDiscoveredBills,
  type MemberLegislationList,
  mapPartialBill,
  trackedCosponsorDetails,
} from './member-legislation-mapper.js';
import type { TrackedMember } from './records.js';

function item(overrides: Partial<MemberLegislationItem> = {}): MemberLegislationItem {
  return {
    congress: 119,
    type: 'HR',
    number: '1234',
    amendmentNumber: null,
    title: 'A bill to do a thing',
    introducedDate: '2025-02-10',
    latestAction: { actionDate: '2026-01-01', text: 'Referred to committee' },
    policyArea: { name: 'Health' },
    url: 'https://api.congress.gov/v3/bill/119/hr/1234',
    ...overrides,
  };
}

function member(bioguideId: string, displayName = bioguideId): TrackedMember {
  return { legislatorId: `legislator-${bioguideId}`, bioguideId, displayName };
}

describe('classifyListing', () => {
  it('classifies a bill of the requested congress', () => {
    expect(classifyListing(item(), 119)).toEqual({
      kind: 'bill',
      key: { congress: 119, type: 'hr', number: 1234 },
    });
  });

  it('filters other-congress items silently (the lists span whole careers)', () => {
    expect(classifyListing(item({ congress: 118 }), 119)).toEqual({ kind: 'other-congress' });
  });

  it.each([
    ['an amendmentNumber', item({ amendmentNumber: '5' })],
    ['an /AMDT type', item({ type: 'HAMDT' })],
    ['an /amendment/ URL', item({ type: null, number: null, url: 'https://x/amendment/119/5' })],
  ])('classifies %s as an amendment', (_label, candidate) => {
    expect(classifyListing(candidate, 119)).toEqual({ kind: 'amendment' });
  });

  it('classifies a missing type or number as unknown', () => {
    expect(classifyListing(item({ type: null }), 119).kind).toBe('unknown');
    expect(classifyListing(item({ number: null }), 119).kind).toBe('unknown');
  });

  it('classifies a bill type outside the known list as unknown, not a crash', () => {
    expect(classifyListing(item({ type: 'ZZZZ' }), 119)).toEqual({
      kind: 'unknown',
      detail: 'type ZZZZ, number 1234',
    });
  });
});

describe('groupDiscoveredBills', () => {
  it('combines one bill from a sponsor and a cosponsor into one entry with two pairs', () => {
    const lists: MemberLegislationList[] = [
      { member: member('B001307'), relation: 'sponsored', items: [item()] },
      { member: member('B001299'), relation: 'cosponsored', items: [item()] },
    ];
    const result = groupDiscoveredBills(lists, 119);
    expect(result.bills).toHaveLength(1);
    const [bill] = result.bills;
    expect(bill?.pairs).toEqual([
      { member: member('B001299'), role: 'cosponsor' },
      { member: member('B001307'), role: 'sponsor' },
    ]);
  });

  it('prefers the sponsored listing as the canonical one, even processed after the cosponsored list', () => {
    const lists: MemberLegislationList[] = [
      {
        member: member('B001299'),
        relation: 'cosponsored',
        items: [item({ title: 'Stale cosponsored-list title' })],
      },
      {
        member: member('B001307'),
        relation: 'sponsored',
        items: [item({ title: 'Live sponsored-list title' })],
      },
    ];
    const [bill] = groupDiscoveredBills(lists, 119).bills;
    expect(bill?.listingRelation).toBe('sponsored');
    expect(bill?.listing.title).toBe('Live sponsored-list title');
  });

  it('records amendments and unclassifiable listings as skipped, and drops other-congress silently', () => {
    const lists: MemberLegislationList[] = [
      {
        member: member('B001307'),
        relation: 'sponsored',
        items: [item({ amendmentNumber: '9' }), item({ congress: 118 }), item({ type: null })],
      },
    ];
    const result = groupDiscoveredBills(lists, 119);
    expect(result.bills).toEqual([]);
    expect(result.skipped).toEqual([
      { bioguideId: 'B001307', reason: 'amendment', detail: 'amendment 9' },
      { bioguideId: 'B001307', reason: 'unknown-legislation', detail: 'type null, number 1234' },
    ]);
  });

  it('orders bills by source id as a plain string, not numerically (hr-10 sorts before hr-2)', () => {
    const lists: MemberLegislationList[] = [
      {
        member: member('B001307'),
        relation: 'sponsored',
        items: [item({ number: '2' }), item({ number: '10' })],
      },
    ];
    const result = groupDiscoveredBills(lists, 119);
    expect(result.bills.map((bill) => bill.key.number)).toEqual([10, 2]);
  });

  it('gives one bill listed by two different members two independent pairs, not a duplicate', () => {
    const lists: MemberLegislationList[] = [
      { member: member('B001307'), relation: 'cosponsored', items: [item()] },
      { member: member('B001299'), relation: 'cosponsored', items: [item()] },
    ];
    const result = groupDiscoveredBills(lists, 119);
    expect(result.bills).toHaveLength(1);
    expect(result.bills[0]?.pairs).toHaveLength(2);
  });
});

const SESSION_ID = 'session-119';

function discovered(overrides: Partial<DiscoveredBill> = {}): DiscoveredBill {
  return {
    key: { congress: 119, type: 'hr', number: 1234 },
    listing: item(),
    listingRelation: 'sponsored',
    pairs: [{ member: member('B001307'), role: 'sponsor' }],
    ...overrides,
  };
}

describe('mapPartialBill: the cosponsored-list introducedDate deviation', () => {
  it('sets bills.introduced_on from a sponsored listing', () => {
    const record = mapPartialBill(discovered(), {
      sessionId: SESSION_ID,
      cosponsorDetails: new Map(),
    });
    expect(record.bill.introducedOn).toBe('2025-02-10');
  });

  it('never treats a cosponsored listing’s introducedDate as the bill’s introduced_on', () => {
    const record = mapPartialBill(
      discovered({
        listingRelation: 'cosponsored',
        listing: item({ introducedDate: '2026-09-24' }), // this is Baird's cosponsorship date, not the bill's
        pairs: [{ member: member('B001299'), role: 'cosponsor' }],
      }),
      { sessionId: SESSION_ID, cosponsorDetails: new Map() },
    );
    expect(record.bill.introducedOn).toBeNull();
  });

  it('gives the sponsor’s sponsorship the bill’s introduced date, only when a sponsor pair exists', () => {
    const record = mapPartialBill(discovered(), {
      sessionId: SESSION_ID,
      cosponsorDetails: new Map(),
    });
    const sponsor = record.sponsorships.find((row) => row.role === 'sponsor');
    expect(sponsor).toMatchObject({
      isPrimary: true,
      sponsoredOn: '2025-02-10',
      withdrawnOn: null,
      isOriginalCosponsor: null,
      sourceKey: 'sponsor:B001307',
    });
  });

  it('fills a cosponsor’s date, withdrawal and original flag from cosponsorDetails (fetched at discovery)', () => {
    const record = mapPartialBill(
      discovered({
        listingRelation: 'cosponsored',
        pairs: [{ member: member('S001188'), role: 'cosponsor' }],
      }),
      {
        sessionId: SESSION_ID,
        cosponsorDetails: new Map([
          ['S001188', { sponsoredOn: '2026-06-30', withdrawnOn: null, isOriginalCosponsor: true }],
        ]),
      },
    );
    expect(record.sponsorships).toEqual([
      {
        legislatorId: 'legislator-S001188',
        sponsorName: 'S001188',
        role: 'cosponsor',
        isPrimary: false,
        chamber: null,
        sponsoredOn: '2026-06-30',
        withdrawnOn: null,
        isOriginalCosponsor: true,
        sourceKey: 'cosponsor:S001188:2026-06-30',
      },
    ]);
  });

  it('leaves cosponsor dates null when no detail has been fetched yet for that pair (defensive default)', () => {
    const record = mapPartialBill(
      discovered({
        listingRelation: 'cosponsored',
        pairs: [{ member: member('S001188'), role: 'cosponsor' }],
      }),
      { sessionId: SESSION_ID, cosponsorDetails: new Map() },
    );
    expect(record.sponsorships[0]).toMatchObject({
      sponsoredOn: null,
      withdrawnOn: null,
      isOriginalCosponsor: null,
    });
  });

  it('falls back to the display identifier when the listing title is blank', () => {
    const record = mapPartialBill(discovered({ listing: item({ title: '   ' }) }), {
      sessionId: SESSION_ID,
      cosponsorDetails: new Map(),
    });
    expect(record.bill.title).toBe('H.R. 1234');
  });
});

describe('trackedCosponsorDetails', () => {
  function cosponsor(overrides: Partial<BillCosponsor> = {}): BillCosponsor {
    return {
      bioguideId: 'S001188',
      fullName: 'Sen. Young',
      state: 'IN',
      party: 'R',
      sponsorshipDate: '2026-01-01',
      sponsorshipWithdrawnDate: null,
      isOriginalCosponsor: false,
      ...overrides,
    };
  }

  it('drops cosponsors from other states', () => {
    expect(trackedCosponsorDetails([cosponsor({ state: 'OH' })], 'IN').size).toBe(0);
  });

  it.each([
    [
      'withdrawn entry first, active entry second',
      [
        cosponsor({ sponsorshipDate: '2026-01-01', sponsorshipWithdrawnDate: '2026-02-01' }),
        cosponsor({ sponsorshipDate: '2026-06-30', sponsorshipWithdrawnDate: null }),
      ],
    ],
    [
      'active entry first, withdrawn entry second',
      [
        cosponsor({ sponsorshipDate: '2026-06-30', sponsorshipWithdrawnDate: null }),
        cosponsor({ sponsorshipDate: '2026-01-01', sponsorshipWithdrawnDate: '2026-02-01' }),
      ],
    ],
  ])('keeps the active entry regardless of array order (%s)', (_label, entries) => {
    const details = trackedCosponsorDetails(entries, 'IN');
    expect(details.get('S001188')).toEqual({
      sponsoredOn: '2026-06-30',
      withdrawnOn: null,
      isOriginalCosponsor: false,
    });
  });

  it.each([
    ['earlier first', ['2026-01-01', '2026-06-30']],
    ['later first', ['2026-06-30', '2026-01-01']],
  ])(
    'when every entry is withdrawn, keeps the one with the latest sponsorship date (%s)',
    (_label, dates) => {
      const entries = dates.map((date) =>
        cosponsor({ sponsorshipDate: date, sponsorshipWithdrawnDate: '2026-07-01' }),
      );
      expect(trackedCosponsorDetails(entries, 'IN').get('S001188')).toMatchObject({
        sponsoredOn: '2026-06-30',
      });
    },
  );
});
