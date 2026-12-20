import { seedAll } from '@just-us/db';
import { useTestDatabase } from '@just-us/db/testing';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  insertReadModelScenario,
  SCENARIO_BILL_ROUTE_KEYS,
  SCENARIO_BILL_SLUGS,
  SCENARIO_CRS_ACTION_DATES,
  SCENARIO_LEGISLATOR_SLUGS,
  SCENARIO_VOTE_KEYS,
} from '../../testing/read-model-scenario.js';
import type { BillPageView } from './bill-page-view.js';
import { readBillPages } from './read-bill-pages.js';

const BILLS = SCENARIO_BILL_SLUGS;

describe('readBillPages', () => {
  const testDatabase = useTestDatabase();
  let views: readonly BillPageView[] = [];
  let bioguideId = '';

  beforeEach(async () => {
    await seedAll(testDatabase.db);
    bioguideId = (await insertReadModelScenario(testDatabase.db)).federalRepresentativeBioguideId;
    views = await readBillPages(testDatabase.db);
  });

  function view(slug: string): BillPageView {
    const found = views.find((candidate) => candidate.slug === slug);
    if (found === undefined) {
      throw new Error(`no view for ${slug}`);
    }
    return found;
  }

  it('returns every bill, ordered by level, session, type and number', () => {
    expect(views.map((entry) => entry.slug)).toEqual([
      BILLS.federalHouseBill,
      BILLS.federalSenateBill,
      BILLS.federalPendingBill,
      BILLS.indianaHouseBill,
      BILLS.indianaSecondBill,
      BILLS.indianaEmptyBill,
    ]);
  });

  it('carries the route key, slug and identity fields', () => {
    expect(view(BILLS.federalHouseBill)).toMatchObject({
      routeKey: SCENARIO_BILL_ROUTE_KEYS.federalHouseBill,
      slug: BILLS.federalHouseBill,
      identifier: 'H.R. 5',
      chamberOfOrigin: 'house',
      sessionName: expect.any(String),
      title: 'Test Federal House Bill',
      officialTitle: 'To test the read models.',
      introducedOn: '2025-01-03',
      latestAction: { actedOn: '2026-03-01', description: 'Passed Senate with an amendment.' },
      officialPageUrl: 'https://www.congress.gov/bill/119th-congress/house-bill/5',
      detailPending: false,
    });
  });

  it('gives a federal bill known only from its listing a pending state, not an error or a zero', () => {
    expect(view(BILLS.federalPendingBill)).toMatchObject({
      routeKey: { level: 'federal', sessionIdentifier: '119', billType: 's', number: 3257 },
      identifier: 'S. 3257',
      detailPending: true,
      federalSponsor: null,
      federalCosponsorCount: null,
      sponsorships: [],
      officialSummaryCandidates: [],
    });
    expect(views.filter((entry) => entry.detailPending).map((entry) => entry.slug)).toEqual([
      BILLS.federalPendingBill,
    ]);
  });

  it('reads the federal sponsor from raw and links our member through the bioguide id', () => {
    expect(view(BILLS.federalHouseBill).federalSponsor).toMatchObject({
      bioguideId,
      isHouseMember: true,
      legislatorSlug: SCENARIO_LEGISLATOR_SLUGS.federalRepresentative,
    });
    expect(view(BILLS.federalHouseBill).federalCosponsorCount).toBe(37);
  });

  it('gives a non-Indiana sponsor no slug and a bill without cosponsors a count of 0', () => {
    const senateBill = view(BILLS.federalSenateBill);
    expect(senateBill.federalSponsor).toMatchObject({ isHouseMember: false, legislatorSlug: null });
    expect(senateBill.federalCosponsorCount).toBe(0);
  });

  it('gives Indiana bills no federal sponsor and no cosponsor count', () => {
    expect(view(BILLS.indianaHouseBill)).toMatchObject({
      federalSponsor: null,
      federalCosponsorCount: null,
    });
  });

  it('lists live sponsorships with withdrawn kept, removed hidden and unresolved legislator null', () => {
    const sponsorships = view(BILLS.federalHouseBill).sponsorships;
    expect(sponsorships.map((sponsorship) => sponsorship.sponsorName)).toEqual([
      'Rep. Unresolved Name',
      'Sen. Test Senator',
      'Rep. Test Representative',
    ]);
    expect(sponsorships[0]).toMatchObject({ legislator: null, isOriginalCosponsor: true });
    expect(sponsorships[1]).toMatchObject({
      role: 'cosponsor',
      withdrawnOn: '2025-04-01',
      legislator: { slug: SCENARIO_LEGISLATOR_SLUGS.federalSenator },
    });
    expect(sponsorships[2]).toMatchObject({
      role: 'sponsor',
      isPrimary: true,
      chamber: null,
      legislator: {
        slug: SCENARIO_LEGISLATOR_SLUGS.federalRepresentative,
        displayName: 'Test Representative CD-07',
        familyName: 'Representative',
        party: 'Democratic',
      },
    });
  });

  it('carries all four Indiana roles with their chambers', () => {
    expect(
      view(BILLS.indianaHouseBill).sponsorships.map((sponsorship) => [
        sponsorship.role,
        sponsorship.chamber,
        sponsorship.legislator?.slug ?? null,
      ]),
    ).toEqual([
      ['author', 'house', SCENARIO_LEGISLATOR_SLUGS.stateRepresentative],
      ['coauthor', 'house', null],
      ['cosponsor', 'senate', SCENARIO_LEGISLATOR_SLUGS.closedThenOpenLegislator],
      ['sponsor', 'senate', SCENARIO_LEGISLATOR_SLUGS.stateSenator],
    ]);
  });

  it('lists live actions in sequence order, the removed one hidden', () => {
    expect(view(BILLS.federalHouseBill).actions).toEqual([
      {
        sequence: 1,
        actedOn: '2025-01-03',
        actedAt: null,
        chamber: 'house',
        description: 'Introduced in House',
        classification: [],
      },
      {
        sequence: 2,
        actedOn: '2025-03-01',
        actedAt: '2025-03-01T20:15:00.000Z',
        chamber: 'house',
        description: 'Passed House',
        classification: [],
      },
    ]);
  });

  it('lists live versions with mapped links, the removed one hidden, never a text_url', () => {
    const versions = view(BILLS.federalHouseBill).versions;
    expect(versions.map((version) => version.sourceKey)).toEqual(['ih', 'rh', 'rs', 'es']);
    expect(versions[0]?.links.map((link) => link.mediaType)).toEqual([
      'text/html',
      'application/pdf',
      'application/xml',
    ]);
    expect(versions[1]?.links).toEqual([]);
    expect(JSON.stringify(versions)).not.toContain('text_url');
  });

  it('lists live roll calls on the bill, newest first, the removed vote hidden', () => {
    expect(view(BILLS.federalHouseBill).rollCalls).toEqual([
      {
        voteRouteKey: {
          level: 'federal',
          chamber: 'house',
          sessionIdentifier: '119',
          congressSession: 1,
          rollCallNumber: 17,
          sourceId: SCENARIO_VOTE_KEYS.houseVote.sourceId,
        },
        votedOn: '2025-03-01',
        votedAt: '2025-03-01T20:15:00.000Z',
        question: 'On Passage',
        amendmentNumber: null,
        description: null,
        result: 'Passed',
        passed: true,
        yesCount: 430,
        noCount: 0,
        presentCount: 0,
        notVotingCount: 2,
      },
    ]);
    expect(
      view(BILLS.indianaHouseBill).rollCalls.map((rollCall) => rollCall.voteRouteKey.sourceId),
    ).toEqual([SCENARIO_VOTE_KEYS.indianaSenateVote.sourceId]);
  });

  describe('official summary candidates (M2-07 S6)', () => {
    it('are the current CRS rows on live versions only, latest action date first', () => {
      const candidates = view(BILLS.federalHouseBill).officialSummaryCandidates;
      expect(
        candidates.map((candidate) => [candidate.versionSourceKey, candidate.crsActionDate]),
      ).toEqual([
        ['rh', SCENARIO_CRS_ACTION_DATES.rh],
        ['ih', SCENARIO_CRS_ACTION_DATES.ih],
      ]);
    });

    it('never include llm or human rows, a row on a removed version, or a non-current row', () => {
      const candidates = view(BILLS.federalHouseBill).officialSummaryCandidates;
      expect(candidates.every((candidate) => candidate.generator === 'crs')).toBe(true);
      expect(candidates.every((candidate) => candidate.isCurrent)).toBe(true);
      expect(candidates.every((candidate) => candidate.model === null)).toBe(true);
      expect(
        candidates.some((candidate) => candidate.crsActionDate === SCENARIO_CRS_ACTION_DATES.eh),
      ).toBe(false);
      expect(
        candidates.some(
          (candidate) => candidate.crsActionDate === SCENARIO_CRS_ACTION_DATES.ihSuperseded,
        ),
      ).toBe(false);
    });

    it('include the Indiana LSA digest, and are empty for a bill with none', () => {
      expect(view(BILLS.indianaHouseBill).officialSummaryCandidates).toEqual([
        expect.objectContaining({
          generator: 'lsa',
          crsActionDate: null,
          headline: 'Test digest.',
          versionSourceKey: 'HB1001.01.INTR',
        }),
      ]);
      expect(view(BILLS.indianaSecondBill).officialSummaryCandidates).toEqual([]);
    });
  });

  it('gives a bill with nothing attached empty lists', () => {
    expect(view(BILLS.indianaEmptyBill)).toMatchObject({
      sponsorships: [],
      actions: [],
      versions: [],
      rollCalls: [],
      officialSummaryCandidates: [],
      latestAction: null,
    });
  });

  it('keyed selection returns only the named slugs in canonical order', async () => {
    const keyed = await readBillPages(testDatabase.db, {
      kind: 'keys',
      keys: [BILLS.indianaHouseBill, 'no-such-bill', BILLS.federalHouseBill],
    });
    expect(keyed.map((entry) => entry.slug)).toEqual([
      BILLS.federalHouseBill,
      BILLS.indianaHouseBill,
    ]);
    expect(keyed[0]).toEqual(view(BILLS.federalHouseBill));
  });
});
