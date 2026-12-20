import { describe, expect, it } from 'vitest';
import { loadBillPageRows, loadStoredJson } from '../../testing/read-model-fixtures.js';
import { WebStoredDataInvalidError } from '../errors.js';
import { assembleBillPageViews } from './assemble-bill-page-views.js';
import type { BillPageView } from './bill-page-view.js';
import { compareOfficialSummaryCandidates } from './official-summary-candidates.js';
import type { BillPageRows } from './query-bill-page-rows.js';

const rows = loadBillPageRows();
const views = assembleBillPageViews(rows);

function view(slug: string): BillPageView {
  const found = views.find((candidate) => candidate.slug === slug);
  if (found === undefined) {
    throw new Error(`no view for ${slug}`);
  }
  return found;
}

describe('assembleBillPageViews on recorded rows', () => {
  it('orders bills by level, session, type, number', () => {
    expect(views.map((entry) => entry.slug)).toEqual([
      'hr-1-119',
      'hr-6500-119',
      'hr-9535-119',
      'hr-10401-119',
      's-68-119',
      's-2398-119',
      'hb-1001-2026',
      'sb-40-2026',
    ]);
  });

  it('hr-1-119: route key, federal sponsor from raw, cosponsors 0 when absent, 47 roll calls newest first', () => {
    const hr1 = view('hr-1-119');
    expect(hr1.routeKey).toEqual({
      level: 'federal',
      sessionIdentifier: '119',
      billType: 'hr',
      number: 1,
    });
    expect(hr1.identifier).toBe('H.R. 1');
    expect(hr1.federalSponsor).toMatchObject({
      bioguideId: 'A000375',
      isHouseMember: true,
      legislatorSlug: null,
    });
    expect(hr1.federalCosponsorCount).toBe(0);
    expect(hr1.rollCalls).toHaveLength(47);
    const dates = hr1.rollCalls.map((rollCall) => rollCall.votedOn);
    expect(dates).toEqual(dates.toSorted().toReversed());
    expect(hr1.latestAction?.actedOn).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it('hr-1-119: four current CRS candidates ordered best first, the 168 KB body intact', () => {
    const candidates = view('hr-1-119').officialSummaryCandidates;
    expect(candidates).toHaveLength(4);
    expect(candidates).toEqual(candidates.toSorted(compareOfficialSummaryCandidates));
    expect(candidates.every((candidate) => candidate.generator === 'crs')).toBe(true);
    expect(candidates.every((candidate) => candidate.crsActionDate !== null)).toBe(true);
    expect(
      Math.max(...candidates.map((candidate) => candidate.bodyMarkdown.length)),
    ).toBeGreaterThan(100_000);
  });

  it('hr-6500-119: current CRS on three versions', () => {
    const versions = view('hr-6500-119').officialSummaryCandidates.map((c) => c.versionSourceKey);
    expect(new Set(versions).size).toBe(3);
  });

  it('hb-1001-2026: one LSA candidate without a CRS date, Indiana sponsor fields null', () => {
    const hb = view('hb-1001-2026');
    expect(hb.officialSummaryCandidates).toHaveLength(1);
    expect(hb.officialSummaryCandidates[0]).toMatchObject({
      generator: 'lsa',
      crsActionDate: null,
    });
    expect(hb.federalSponsor).toBeNull();
    expect(hb.federalCosponsorCount).toBeNull();
    expect(hb.sponsorships.every((sponsorship) => sponsorship.chamber !== null)).toBe(true);
  });

  it('sb-40-2026 and s-68-119 have no official summary; s-68-119 is a senator sponsor', () => {
    expect(view('sb-40-2026').officialSummaryCandidates).toEqual([]);
    const s68 = view('s-68-119');
    expect(s68.officialSummaryCandidates).toEqual([]);
    expect(s68.federalSponsor).toMatchObject({ isHouseMember: false, district: null });
    expect(s68.federalCosponsorCount).toBe(6);
  });

  it('hr-9535-119 keeps its withdrawn cosponsor', () => {
    expect(
      view('hr-9535-119').sponsorships.some((sponsorship) => sponsorship.withdrawnOn !== null),
    ).toBe(true);
  });

  it('s-2398-119 keeps a version with no links; hr-10401-119 has no versions', () => {
    expect(view('s-2398-119').versions.some((version) => version.links.length === 0)).toBe(true);
    expect(view('hr-10401-119').versions).toEqual([]);
  });

  it('versions are in sequence order with mapped links and never a text_url', () => {
    for (const entry of views) {
      const sequences = entry.versions.map((version) => version.sequence);
      expect(sequences).toEqual(sequences.toSorted((left, right) => left - right));
      for (const version of entry.versions) {
        expect(Object.keys(version).toSorted()).toEqual([
          'links',
          'name',
          'publishedOn',
          'sequence',
          'sourceKey',
        ]);
        for (const link of version.links) {
          expect(Object.keys(link).toSorted()).toEqual(['mediaType', 'url']);
        }
      }
    }
  });

  it('actions are in sequence order with ISO instants', () => {
    for (const entry of views) {
      const sequences = entry.actions.map((action) => action.sequence);
      expect(sequences).toEqual(sequences.toSorted((left, right) => left - right));
      for (const action of entry.actions) {
        expect(action.actedAt === null || /Z$/.test(action.actedAt)).toBe(true);
      }
    }
  });

  it('marks every recorded (detail-fetched) bill as not pending', () => {
    expect(views.every((entry) => !entry.detailPending)).toBe(true);
  });

  it('is frozen plain JSON', () => {
    expect(Object.isFrozen(view('hr-1-119').officialSummaryCandidates[0])).toBe(true);
    expect(JSON.parse(JSON.stringify(views))).toEqual(views);
  });
});

describe('assembleBillPageViews on edited rows', () => {
  const federalRoot = rows.bills.find((root) => root.slug === 'hr-1-119');
  if (federalRoot === undefined) {
    throw new Error('recorded rows hold no hr-1-119');
  }

  it('sets legislatorSlug when the raw sponsor is one of ours', () => {
    const edited: BillPageRows = {
      ...rows,
      bills: rows.bills.map((root) =>
        root === federalRoot ? { ...root, federalSponsorSlug: 'andre-carson' } : root,
      ),
    };
    expect(assembleBillPageViews(edited)[0]?.federalSponsor?.legislatorSlug).toBe('andre-carson');
  });

  it('throws WEB_STORED_DATA_INVALID naming the bill when the raw sponsor lacks bioguideId', () => {
    const { bioguideId: _dropped, ...withoutId } = federalRoot.rawSponsor as Record<
      string,
      unknown
    >;
    const edited: BillPageRows = {
      ...rows,
      bills: rows.bills.map((root) =>
        root === federalRoot ? { ...root, rawSponsor: withoutId } : root,
      ),
    };
    expect(() => assembleBillPageViews(edited)).toThrow(/bills\.raw->'sponsors'->0 of hr-1-119/);
  });

  it('gives a federal bill whose detail is not fetched a pending state, ignoring its listing raw', () => {
    const listing = loadStoredJson('bill-listing-raw.json', 'listings')['s-3257-119'];
    const edited: BillPageRows = {
      ...rows,
      bills: rows.bills.map((root) =>
        root === federalRoot
          ? { ...root, detailFetched: false, rawSponsor: null, rawCosponsors: null }
          : root,
      ),
    };
    expect(listing).not.toHaveProperty('sponsors');
    expect(assembleBillPageViews(edited)[0]).toMatchObject({
      slug: 'hr-1-119',
      detailPending: true,
      federalSponsor: null,
      federalCosponsorCount: null,
    });
  });

  it('still throws for a fetched federal bill with no sponsor in raw', () => {
    const edited: BillPageRows = {
      ...rows,
      bills: rows.bills.map((root) =>
        root === federalRoot ? { ...root, rawSponsor: null } : root,
      ),
    };
    expect(() => assembleBillPageViews(edited)).toThrow(WebStoredDataInvalidError);
  });

  it('marks a pending Indiana bill pending too, with its federal fields null as always', () => {
    const edited: BillPageRows = {
      ...rows,
      bills: rows.bills.map((root) =>
        root.slug === 'hb-1001-2026' ? { ...root, detailFetched: false } : root,
      ),
    };
    expect(
      assembleBillPageViews(edited).find((entry) => entry.slug === 'hb-1001-2026'),
    ).toMatchObject({
      detailPending: true,
      federalSponsor: null,
      federalCosponsorCount: null,
    });
  });

  it('throws on an unknown sponsorship role', () => {
    const [first, ...rest] = rows.sponsorships;
    if (first === undefined) {
      throw new Error('recorded rows hold no sponsorship');
    }
    const edited: BillPageRows = { ...rows, sponsorships: [{ ...first, role: 'patron' }, ...rest] };
    expect(() => assembleBillPageViews(edited)).toThrow(WebStoredDataInvalidError);
  });

  it('throws on a crs candidate whose structured value has no actionDate', () => {
    const [first, ...rest] = rows.summaries.filter((row) => row.generator === 'crs');
    if (first === undefined) {
      throw new Error('recorded rows hold no crs summary');
    }
    const edited: BillPageRows = {
      ...rows,
      summaries: [
        { ...first, crsStructured: {} },
        ...rest,
        ...rows.summaries.filter((row) => row.generator !== 'crs'),
      ],
    };
    expect(() => assembleBillPageViews(edited)).toThrow(WebStoredDataInvalidError);
  });

  it('gives an unresolved sponsor legislator null', () => {
    const [first, ...rest] = rows.sponsorships;
    if (first === undefined) {
      throw new Error('recorded rows hold no sponsorship');
    }
    const unresolved = {
      ...first,
      legislatorSlug: null,
      legislatorDisplayName: null,
      legislatorFamilyName: null,
      legislatorParty: null,
    };
    const edited: BillPageRows = { ...rows, sponsorships: [unresolved, ...rest] };
    const sponsorships = assembleBillPageViews(edited).flatMap((entry) => entry.sponsorships);
    expect(sponsorships.filter((sponsorship) => sponsorship.legislator === null)).toHaveLength(1);
  });

  it('throws an impossible-state Error on a child whose bill was not read', () => {
    expect(() => assembleBillPageViews({ ...rows, bills: rows.bills.slice(1) })).toThrow(
      /^impossible:/,
    );
  });
});
