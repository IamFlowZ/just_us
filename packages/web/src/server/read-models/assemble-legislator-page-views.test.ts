import { describe, expect, it } from 'vitest';
import { loadLegislatorPageRows } from '../../testing/read-model-fixtures.js';
import { WebStoredDataInvalidError } from '../errors.js';
import {
  assembleLegislatorPageViews,
  deriveSponsorshipActivity,
} from './assemble-legislator-page-views.js';
import { LEGISLATOR_PAGE_LIMITS } from './legislator-page-limits.js';
import type { LegislatorPageView } from './legislator-page-view.js';
import type { LegislatorPageRows } from './query-legislator-page-rows.js';
import { SPONSORSHIP_ROLES } from './sponsorship-roles.js';

const rows = loadLegislatorPageRows();
const views = assembleLegislatorPageViews(rows);

function view(slug: string): LegislatorPageView {
  const found = views.find((candidate) => candidate.slug === slug);
  if (found === undefined) {
    throw new Error(`no view for ${slug}`);
  }
  return found;
}

describe('assembleLegislatorPageViews on recorded rows', () => {
  it('gives one view per legislator row, in slug order', () => {
    expect(views.map((entry) => entry.slug)).toEqual([
      'allissa-impink',
      'andre-carson',
      'andy-zay',
      'mark-genda',
      'todd-young',
    ]);
  });

  it('carries the family name as stored (M2-15 name order)', () => {
    expect(views.map((entry) => [entry.slug, entry.familyName])).toEqual([
      ['allissa-impink', 'Impink'],
      ['andre-carson', 'Carson'],
      ['andy-zay', 'Zay'],
      ['mark-genda', 'Genda'],
      ['todd-young', 'Young'],
    ]);
  });

  it('andre-carson: identity, one term with district, sponsor and cosponsor groups capped at the limit', () => {
    const carson = view('andre-carson');
    expect(carson).toMatchObject({ level: 'federal', party: 'Democratic' });
    expect(carson.terms).toHaveLength(1);
    expect(carson.terms[0]?.district.code).toBe('IN-CD-07');
    expect(carson.sponsorships.map((group) => group.role)).toEqual(['sponsor', 'cosponsor']);
    for (const group of carson.sponsorships) {
      expect(group.recent.length).toBeLessThanOrEqual(LEGISLATOR_PAGE_LIMITS.sponsorshipsPerRole);
      expect(group.total).toBeGreaterThanOrEqual(group.recent.length);
    }
    const total = carson.sponsorships.reduce((sum, group) => sum + group.total, 0);
    expect(total).toBeGreaterThan(LEGISLATOR_PAGE_LIMITS.sponsorshipsPerRole * 2);
    expect(carson.recentVotes).toHaveLength(LEGISLATOR_PAGE_LIMITS.recentVotes);
    expect(carson.voteTotal).toBe(676);
  });

  it('todd-young: the statewide Senate seat has no district number', () => {
    const young = view('todd-young');
    expect(young.terms[0]).toMatchObject({ chamber: 'senate' });
    expect(young.terms[0]?.district).toMatchObject({ code: 'IN-US-SEN', number: null });
    expect(young.voteTotal).toBe(915);
  });

  it('mark-genda: all four Indiana roles, in vocabulary order', () => {
    expect(view('mark-genda').sponsorships.map((group) => group.role)).toEqual([
      ...SPONSORSHIP_ROLES,
    ]);
  });

  it('allissa-impink: no votes gives voteTotal 0 and an empty list', () => {
    const impink = view('allissa-impink');
    expect(impink.voteTotal).toBe(0);
    expect(impink.recentVotes).toEqual([]);
  });

  it('andy-zay: no terms, no sponsorships, and 6 votes (research §3.1 corrected)', () => {
    const zay = view('andy-zay');
    expect(zay.terms).toEqual([]);
    expect(zay.sponsorships).toEqual([]);
    expect(zay.voteTotal).toBe(6);
    expect(zay.recentVotes).toHaveLength(6);
  });

  it('recent votes come newest first, with route keys equal to their columns', () => {
    for (const entry of views) {
      const dates = entry.recentVotes.map((vote) => vote.votedOn);
      expect(dates).toEqual(dates.toSorted().toReversed());
    }
    const [firstRow] = rows.votes;
    const owner = rows.legislators.find((root) => root.id === firstRow?.legislatorId);
    const firstVote = view(owner?.slug ?? '').recentVotes[0];
    expect(firstVote?.voteRouteKey).toEqual({
      level: firstRow?.level,
      chamber: firstRow?.chamber,
      sessionIdentifier: firstRow?.sessionIdentifier,
      congressSession: firstRow?.congressSession,
      rollCallNumber: firstRow?.rollCallNumber,
      sourceId: firstRow?.sourceId,
    });
  });

  it('a vote on no bill has bill null; a vote on a bill carries its route key', () => {
    const allVotes = views.flatMap((entry) => entry.recentVotes);
    for (const vote of allVotes) {
      if (vote.bill !== null) {
        expect(vote.bill.routeKey.number).toBeGreaterThan(0);
        expect(vote.bill.slug).toMatch(/^[a-z]+-\d+-[a-z0-9]+$/);
      }
    }
    const noBillRow = rows.votes.find((row) => row.billSlug === null);
    if (noBillRow !== undefined) {
      expect(
        allVotes.find((vote) => vote.voteRouteKey.sourceId === noBillRow.sourceId)?.bill,
      ).toBeNull();
    }
  });

  it('sponsored bills carry their route key and an activity basis matching the date', () => {
    for (const bill of views.flatMap((entry) =>
      entry.sponsorships.flatMap((group) => group.recent),
    )) {
      expect(bill.billRouteKey.sessionIdentifier).toMatch(/^[a-z0-9]+$/);
      expect(bill.activityBasis === null).toBe(bill.activityOn === null);
    }
  });

  it('freezes every view deeply', () => {
    const carson = view('andre-carson');
    expect(Object.isFrozen(views)).toBe(true);
    expect(Object.isFrozen(carson.sponsorships[0]?.recent[0]?.billRouteKey)).toBe(true);
    expect(Object.isFrozen(carson.terms[0]?.district)).toBe(true);
  });

  it('views are plain JSON: they survive a round trip unchanged', () => {
    expect(JSON.parse(JSON.stringify(views))).toEqual(views);
  });
});

describe('assembleLegislatorPageViews on edited rows', () => {
  it('throws WEB_STORED_DATA_INVALID on an unknown sponsorship role', () => {
    const [first, ...rest] = rows.sponsorships;
    if (first === undefined) {
      throw new Error('recorded rows hold no sponsorship');
    }
    const edited: LegislatorPageRows = {
      ...rows,
      sponsorships: [{ ...first, role: 'sponser' }, ...rest],
    };
    expect(() => assembleLegislatorPageViews(edited)).toThrow(WebStoredDataInvalidError);
    expect(() => assembleLegislatorPageViews(edited)).toThrow(/sponser/);
  });

  it('throws an impossible-state Error on a child row whose parent was not read', () => {
    const edited: LegislatorPageRows = { ...rows, legislators: rows.legislators.slice(1) };
    expect(() => assembleLegislatorPageViews(edited)).toThrow(/^impossible:/);
  });

  it('a legislator with sponsorships but no votes keeps the sponsorships, voteTotal 0 and an empty list', () => {
    // Recorded rows no longer hold this combination (the no-votes fixture, allissa-impink, has no
    // bills either), so mark-genda's vote rows are dropped.
    const genda = rows.legislators.find((root) => root.slug === 'mark-genda');
    if (genda === undefined) {
      throw new Error('recorded rows hold no mark-genda');
    }
    const edited: LegislatorPageRows = {
      ...rows,
      votes: rows.votes.filter((row) => row.legislatorId !== genda.id),
    };
    expect(rows.votes.some((row) => row.legislatorId === genda.id)).toBe(true);
    const editedGenda = assembleLegislatorPageViews(edited).find(
      (candidate) => candidate.slug === 'mark-genda',
    );
    expect(editedGenda?.voteTotal).toBe(0);
    expect(editedGenda?.recentVotes).toEqual([]);
    expect(editedGenda?.sponsorships.map((group) => group.role)).toEqual([...SPONSORSHIP_ROLES]);
    expect(editedGenda?.sponsorships).toEqual(view('mark-genda').sponsorships);
  });

  it('gives no views for no rows', () => {
    expect(
      assembleLegislatorPageViews({ legislators: [], terms: [], sponsorships: [], votes: [] }),
    ).toEqual([]);
  });
});

describe('deriveSponsorshipActivity', () => {
  it('prefers sponsored_on, falls back to introduced_on, and is null without either', () => {
    expect(
      deriveSponsorshipActivity({ sponsoredOn: '2025-02-01', introducedOn: '2025-01-01' }),
    ).toEqual({
      activityOn: '2025-02-01',
      activityBasis: 'sponsored',
    });
    expect(deriveSponsorshipActivity({ sponsoredOn: null, introducedOn: '2025-01-01' })).toEqual({
      activityOn: '2025-01-01',
      activityBasis: 'introduced',
    });
    expect(deriveSponsorshipActivity({ sponsoredOn: null, introducedOn: null })).toEqual({
      activityOn: null,
      activityBasis: null,
    });
  });
});
