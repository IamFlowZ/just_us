import { describe, expect, it } from 'vitest';
import { BILL_TYPES } from '../bill-types.js';
import {
  billSubresourceUrl,
  CONGRESS_GOV_PAGE_SIZE,
  memberLegislationUrl,
} from '../congress-gov/congress-gov-urls.js';
import { billCosponsorsPageSchema } from '../congress-gov/schemas/bills.js';
import {
  cosponsoredLegislationPageSchema,
  type MemberLegislationItem,
  sponsoredLegislationPageSchema,
} from '../congress-gov/schemas/member-legislation.js';
import { readJsonFixture } from '../testing/federal-fixtures.js';
import {
  classifyListing,
  groupDiscoveredBills,
  type MemberLegislationList,
  mapPartialBill,
  mapVoteLinkedPartialBill,
  trackedCosponsorDetails,
} from './member-legislation-mapper.js';
import type { TrackedMember } from './records.js';

const PAGE = { offset: 0, limit: CONGRESS_GOV_PAGE_SIZE };
const BAIRD: TrackedMember = {
  legislatorId: 'legislator-baird',
  bioguideId: 'B001307',
  displayName: 'James R. Baird',
};
const BANKS: TrackedMember = {
  legislatorId: 'legislator-banks',
  bioguideId: 'B001299',
  displayName: 'Jim Banks',
};
const MESSMER: TrackedMember = {
  legislatorId: 'legislator-messmer',
  bioguideId: 'M001233',
  displayName: 'Mark B. Messmer',
};

async function sponsored(member: TrackedMember): Promise<MemberLegislationList> {
  const page = await readJsonFixture(
    memberLegislationUrl(member.bioguideId, 'sponsored', PAGE),
    sponsoredLegislationPageSchema,
  );
  return { member, relation: 'sponsored', items: page.value.sponsoredLegislation };
}

async function cosponsored(member: TrackedMember): Promise<MemberLegislationList> {
  const page = await readJsonFixture(
    memberLegislationUrl(member.bioguideId, 'cosponsored', PAGE),
    cosponsoredLegislationPageSchema,
  );
  return { member, relation: 'cosponsored', items: page.value.cosponsoredLegislation };
}

function itemLabeled(list: MemberLegislationList, label: string): MemberLegislationItem {
  const item = list.items.find(
    (candidate) =>
      `${candidate.type ?? 'AMDT'}${candidate.number ?? candidate.amendmentNumber}` === label,
  );
  if (item === undefined) {
    throw new Error(`no ${label} in the fixture`);
  }
  return item;
}

describe('classifyListing', () => {
  it('classifies bills, other congresses, amendments and unknown kinds', async () => {
    const banks = await sponsored(BANKS);
    expect(classifyListing(itemLabeled(banks, 'S5451'), 119)).toEqual({
      kind: 'bill',
      key: { congress: 119, type: 's', number: 5451 },
    });
    expect(classifyListing(itemLabeled(banks, 'AMDT6575'), 119)).toEqual({ kind: 'amendment' });
    expect(classifyListing(itemLabeled(banks, 'AMDT254'), 119)).toEqual({ kind: 'other-congress' });
    const s5451 = itemLabeled(banks, 'S5451');
    expect(classifyListing({ ...s5451, type: 'XYZ' }, 119)).toMatchObject({ kind: 'unknown' });
    expect(classifyListing({ ...s5451, number: null }, 119)).toMatchObject({ kind: 'unknown' });
    expect(classifyListing({ ...s5451, type: 'SAMDT' }, 119)).toEqual({ kind: 'amendment' });
  });
});

describe('groupDiscoveredBills', () => {
  it('groups the recorded lists, dropping other congresses and skipping amendments', async () => {
    const lists = [
      await sponsored(BAIRD),
      await cosponsored(BAIRD),
      await sponsored(BANKS),
      await cosponsored(BANKS),
    ];
    const result = groupDiscoveredBills(lists, 119);
    expect(result.bills.map((bill) => `${bill.key.type}${bill.key.number}`)).toEqual([
      'hr10556',
      'hr1266',
      'hr361',
      'hr7194',
      'hr8648',
      'hr9535',
      'hr9663',
      's2821',
      's3525',
      's5451',
      's942',
      'sres891',
    ]);
    expect(result.skipped).toEqual([
      { bioguideId: 'B001299', reason: 'amendment', detail: 'amendment 6575' },
      { bioguideId: 'B001299', reason: 'amendment', detail: 'amendment 6744' },
    ]);
  });

  it('gives a bill in two members’ lists one entry with both pairs, preferring the sponsored listing', async () => {
    const bairdCosponsored = await cosponsored(BAIRD);
    const messmerCosponsored = await cosponsored(MESSMER);
    const hr10556 = itemLabeled(bairdCosponsored, 'HR10556');
    const asSponsored: MemberLegislationList = {
      member: BANKS,
      relation: 'sponsored',
      items: [hr10556],
    };
    const result = groupDiscoveredBills([messmerCosponsored, bairdCosponsored, asSponsored], 119);
    const bill = result.bills.find((candidate) => candidate.key.number === 10556);
    expect(bill?.pairs.map((pair) => `${pair.role}:${pair.member.bioguideId}`)).toEqual([
      'cosponsor:B001307',
      'cosponsor:M001233',
      'sponsor:B001299',
    ]);
    expect(bill?.listingRelation).toBe('sponsored');
    // The same input in another order gives the same result.
    expect(groupDiscoveredBills([asSponsored, bairdCosponsored, messmerCosponsored], 119)).toEqual(
      result,
    );
  });
});

describe('mapPartialBill', () => {
  it('maps a sponsored listing with the sponsor dated by the introduction', async () => {
    const [bill] = groupDiscoveredBills([await sponsored(BANKS)], 119).bills.filter(
      (candidate) => candidate.key.number === 5451,
    );
    if (bill === undefined) {
      throw new Error('S. 5451 not discovered');
    }
    const record = mapPartialBill(bill, { sessionId: 'session-119', cosponsorDetails: new Map() });
    expect(record.bill).toMatchObject({
      level: 'federal',
      source: 'congress_gov',
      sourceId: '119-s-5451',
      sessionId: 'session-119',
      chamber: 'senate',
      billType: 's',
      number: 5451,
      identifier: 'S. 5451',
      slug: 's-5451-119',
      introducedOn: '2026-09-22',
      latestActionOn: '2026-09-22',
      policyArea: null,
      sourceUrl: 'https://www.congress.gov/bill/119th-congress/senate-bill/5451',
    });
    expect(record.bill.title).toMatch(/^A bill to amend the Higher Education Act/);
    expect(record.sponsorships).toEqual([
      {
        legislatorId: 'legislator-banks',
        sponsorName: 'Jim Banks',
        role: 'sponsor',
        isPrimary: true,
        chamber: null,
        sponsoredOn: '2026-09-22',
        withdrawnOn: null,
        isOriginalCosponsor: null,
        sourceKey: 'sponsor:B001299',
      },
    ]);
  });

  it('dates cosponsors from /cosponsors and leaves introduced_on to hydration', async () => {
    const [bill] = groupDiscoveredBills([await cosponsored(BAIRD)], 119).bills.filter(
      (candidate) => candidate.key.number === 9535,
    );
    if (bill === undefined) {
      throw new Error('H.R. 9535 not discovered');
    }
    const cosponsors = await readJsonFixture(
      billSubresourceUrl({ congress: 119, type: 'hr', number: 9535 }, 'cosponsors', PAGE),
      billCosponsorsPageSchema,
    );
    const details = trackedCosponsorDetails(cosponsors.value.cosponsors, 'IN');
    const record = mapPartialBill(bill, { sessionId: 'session-119', cosponsorDetails: details });
    // In a cosponsored list, introducedDate is the cosponsorship date: never stored as introduced_on.
    expect(bill.listing.introducedDate).toBe('2026-06-30');
    expect(record.bill.introducedOn).toBeNull();
    expect(record.sponsorships).toEqual([
      expect.objectContaining({
        role: 'cosponsor',
        isPrimary: false,
        sponsoredOn: '2026-06-30',
        withdrawnOn: null,
        isOriginalCosponsor: true,
        // Keyed by the discovery-fetched date, exactly as hydration will key it.
        sourceKey: 'cosponsor:B001307:2026-06-30',
      }),
    ]);
    const withoutDetails = mapPartialBill(bill, {
      sessionId: 'session-119',
      cosponsorDetails: new Map(),
    });
    expect(withoutDetails.sponsorships[0]).toMatchObject({
      sponsoredOn: null,
      isOriginalCosponsor: null,
      sourceKey: 'cosponsor:B001307:undated',
    });
  });

  it('falls back to the display identifier for a blank title, for every bill type', async () => {
    const [bill] = groupDiscoveredBills([await sponsored(BANKS)], 119).bills;
    if (bill === undefined) {
      throw new Error('nothing discovered');
    }
    for (const entry of BILL_TYPES) {
      const key = { congress: 119, type: entry.code, number: 12 };
      const record = mapPartialBill(
        { ...bill, key, listing: { ...bill.listing, title: '  ' } },
        { sessionId: 's', cosponsorDetails: new Map() },
      );
      expect(record.bill.title).toBe(`${entry.display} 12`);
      expect(record.bill.chamber).toBe(entry.chamber);
    }
  });
});

describe('trackedCosponsorDetails', () => {
  it('keeps tracked-state cosponsors, withdrawn ones included', async () => {
    const cosponsors = await readJsonFixture(
      billSubresourceUrl({ congress: 119, type: 'hr', number: 9535 }, 'cosponsors', PAGE),
      billCosponsorsPageSchema,
    );
    expect(Object.fromEntries(trackedCosponsorDetails(cosponsors.value.cosponsors, 'IN'))).toEqual({
      B001307: { sponsoredOn: '2026-06-30', withdrawnOn: null, isOriginalCosponsor: true },
      M001233: { sponsoredOn: '2026-06-30', withdrawnOn: '2026-07-22', isOriginalCosponsor: true },
      S001188: { sponsoredOn: '2026-07-27', withdrawnOn: null, isOriginalCosponsor: false },
    });
  });

  it('prefers an active entry over a withdrawn one for the same person', async () => {
    const cosponsors = await readJsonFixture(
      billSubresourceUrl({ congress: 119, type: 'hr', number: 9535 }, 'cosponsors', PAGE),
      billCosponsorsPageSchema,
    );
    const messmer = cosponsors.value.cosponsors.find(
      (cosponsor) => cosponsor.bioguideId === 'M001233',
    );
    if (messmer === undefined) {
      throw new Error('no Messmer');
    }
    const readded = {
      ...messmer,
      sponsorshipDate: '2026-08-01',
      sponsorshipWithdrawnDate: null,
      isOriginalCosponsor: false,
    };
    expect(trackedCosponsorDetails([messmer, readded], 'IN').get('M001233')).toEqual({
      sponsoredOn: '2026-08-01',
      withdrawnOn: null,
      isOriginalCosponsor: false,
    });
  });
});

describe('mapVoteLinkedPartialBill', () => {
  it('uses the display identifier as a placeholder title', () => {
    expect(
      mapVoteLinkedPartialBill({ congress: 119, type: 'hr', number: 5103 }, { sessionId: 's' }),
    ).toEqual({
      level: 'federal',
      source: 'congress_gov',
      sourceId: '119-hr-5103',
      sessionId: 's',
      chamber: 'house',
      billType: 'hr',
      number: 5103,
      identifier: 'H.R. 5103',
      slug: 'hr-5103-119',
      title: 'H.R. 5103',
      officialTitle: null,
      sourceUrl: 'https://www.congress.gov/bill/119th-congress/house-bill/5103',
    });
  });
});
