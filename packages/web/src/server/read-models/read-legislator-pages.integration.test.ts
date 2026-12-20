import { seedAll } from '@just-us/db';
import { useTestDatabase } from '@just-us/db/testing';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  insertReadModelScenario,
  SCENARIO_BILL_ROUTE_KEYS,
  SCENARIO_BILL_SLUGS,
  SCENARIO_LEGISLATOR_SLUGS,
  SCENARIO_VOTE_KEYS,
} from '../../testing/read-model-scenario.js';
import type { LegislatorPageView } from './legislator-page-view.js';
import { readLegislatorPages } from './read-legislator-pages.js';

const SLUGS = SCENARIO_LEGISLATOR_SLUGS;

describe('readLegislatorPages', () => {
  const testDatabase = useTestDatabase();
  let views: readonly LegislatorPageView[] = [];

  beforeEach(async () => {
    await seedAll(testDatabase.db);
    await insertReadModelScenario(testDatabase.db);
    views = await readLegislatorPages(testDatabase.db);
  });

  function view(slug: string): LegislatorPageView {
    const found = views.find((candidate) => candidate.slug === slug);
    if (found === undefined) {
      throw new Error(`no view for ${slug}`);
    }
    return found;
  }

  it('returns every legislator, inactive and termless included, in slug order', () => {
    expect(views.map((entry) => entry.slug)).toEqual(Object.values(SLUGS).toSorted());
  });

  it('carries identity fields as stored', () => {
    expect(view(SLUGS.federalRepresentative)).toMatchObject({
      displayName: 'Test Representative CD-07',
      level: 'federal',
      party: 'Democratic',
      websiteUrl: 'https://example.invalid/representative',
    });
  });

  it('lists live terms only, start_on desc, with district code, name and number', () => {
    expect(view(SLUGS.removedTermLegislator).terms).toEqual([]);
    expect(view(SLUGS.closedThenOpenLegislator).terms).toEqual([
      {
        chamber: 'senate',
        party: 'Republican',
        startOn: '2022-11-09',
        endOn: null,
        district: { code: 'IN-SD-20', name: expect.stringContaining('20'), number: 20 },
      },
      {
        chamber: 'house',
        party: 'Independent',
        startOn: '2020-11-04',
        endOn: '2022-11-08',
        district: { code: 'IN-HD-20', name: expect.stringContaining('20'), number: 20 },
      },
    ]);
    expect(view(SLUGS.federalSenator).terms[0]?.district).toMatchObject({
      code: 'IN-US-SEN',
      number: null,
    });
  });

  it('groups live, non-withdrawn sponsorships by role with totals and bill route keys', () => {
    expect(view(SLUGS.federalRepresentative).sponsorships).toEqual([
      {
        role: 'sponsor',
        total: 1,
        recent: [
          {
            billRouteKey: SCENARIO_BILL_ROUTE_KEYS.federalHouseBill,
            billSlug: SCENARIO_BILL_SLUGS.federalHouseBill,
            billIdentifier: 'H.R. 5',
            billTitle: 'Test Federal House Bill',
            sessionName: expect.any(String),
            activityOn: '2025-01-03',
            activityBasis: 'sponsored',
          },
        ],
      },
    ]);
    // The withdrawn cosponsorship of H.R. 5 is excluded; only S. 7 counts.
    expect(view(SLUGS.federalSenator).sponsorships).toEqual([
      expect.objectContaining({ role: 'cosponsor', total: 1 }),
    ]);
    // The removed cosponsorship of H.R. 5 is excluded.
    expect(view(SLUGS.stateSenator).sponsorships.map((group) => group.role)).toEqual(['sponsor']);
  });

  it('orders a role newest first by activity, falling back to introduced_on', () => {
    const authored = view(SLUGS.stateRepresentative).sponsorships;
    expect(authored).toHaveLength(1);
    expect(authored[0]?.recent.map((bill) => [bill.billSlug, bill.activityBasis])).toEqual([
      [SCENARIO_BILL_SLUGS.indianaSecondBill, 'introduced'],
      [SCENARIO_BILL_SLUGS.indianaHouseBill, 'introduced'],
    ]);
  });

  it('caps each list at its limit while totals count every row', async () => {
    const capped = await readLegislatorPages(
      testDatabase.db,
      { sponsorshipsPerRole: 1, recentVotes: 1 },
      { kind: 'keys', keys: [SLUGS.stateRepresentative] },
    );
    expect(capped[0]?.sponsorships[0]).toMatchObject({ role: 'author', total: 2 });
    expect(capped[0]?.sponsorships[0]?.recent).toHaveLength(1);
    expect(capped[0]?.sponsorships[0]?.recent[0]?.billSlug).toBe(
      SCENARIO_BILL_SLUGS.indianaSecondBill,
    );
  });

  it('lists recent votes with position, excluding removed votes and removed positions', () => {
    const representative = view(SLUGS.stateRepresentative);
    expect(representative.voteTotal).toBe(1);
    expect(representative.recentVotes).toEqual([
      {
        voteRouteKey: {
          level: 'state',
          chamber: 'senate',
          sessionIdentifier: '2026',
          congressSession: null,
          rollCallNumber: 40,
          sourceId: SCENARIO_VOTE_KEYS.indianaSenateVote.sourceId,
        },
        votedOn: '2026-02-10',
        chamber: 'senate',
        question: 'HB 1001 - Third Reading',
        description: null,
        result: 'pass',
        passed: true,
        option: 'yes',
        rawOption: 'yea',
        bill: {
          routeKey: SCENARIO_BILL_ROUTE_KEYS.indianaHouseBill,
          slug: SCENARIO_BILL_SLUGS.indianaHouseBill,
          identifier: 'HB 1001',
          title: 'Test Indiana House Bill',
        },
      },
    ]);
    expect(view(SLUGS.removedTermLegislator)).toMatchObject({ voteTotal: 0, recentVotes: [] });
  });

  it('gives a vote on no bill bill null, and a federal vote its congress session', () => {
    const [senateVote] = view(SLUGS.federalSenator).recentVotes;
    expect(senateVote?.bill).toBeNull();
    expect(senateVote?.voteRouteKey).toMatchObject({ congressSession: 2, rollCallNumber: 31 });
  });

  it('keeps an inactive legislator with no terms and one vote', () => {
    expect(view(SLUGS.inactiveLegislator)).toMatchObject({
      terms: [],
      sponsorships: [],
      voteTotal: 1,
    });
    expect(view(SLUGS.inactiveLegislator).recentVotes[0]?.option).toBe('excused');
  });

  it('keyed selection returns only the named slugs, in slug order, skipping unknown ones', async () => {
    const keyed = await readLegislatorPages(testDatabase.db, undefined, {
      kind: 'keys',
      keys: [SLUGS.stateSenator, 'no-such-legislator', SLUGS.federalSenator],
    });
    expect(keyed.map((entry) => entry.slug)).toEqual(
      [SLUGS.stateSenator, SLUGS.federalSenator].toSorted(),
    );
    expect(keyed).toEqual(views.filter((entry) => keyed.some((k) => k.slug === entry.slug)));
  });

  it('rejects limits outside 1..50 before querying', async () => {
    await expect(
      readLegislatorPages(testDatabase.db, { sponsorshipsPerRole: 0, recentVotes: 20 }),
    ).rejects.toThrow(RangeError);
  });
});
