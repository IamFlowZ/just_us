/**
 * Acceptance tests for hydration (AC2), independent of the implementer's own tests: hand-built
 * `HydrationBundle`s covering the invariants the mapper enforces beyond the zod schemas (a bill type
 * or identity that disagrees with what was requested, an unparsable action time, colliding version
 * keys), the Indiana-only sponsorship filter with unresolved sponsors kept rather than dropped, and
 * GovInfo URL derivation for the two bill types the card calls out for extra scrutiny (hjres,
 * sconres).
 */
import type { HttpResponseMeta } from '@just-us/shared';
import { describe, expect, it } from 'vitest';
import { SourceDataError } from '../../common/errors.js';
import type { BillKey } from '../bill-types.js';
import type {
  BillActionItem,
  BillCosponsor,
  BillDetail,
  BillSummaryItem,
  BillTextVersion,
} from '../congress-gov/schemas/bills.js';
import {
  ACTION_SOURCE_SYSTEM_CHAMBERS,
  actionChamber,
  actionClassification,
  actionSourceKeys,
  type HydrationBundle,
  mapHydratedBill,
} from './bill-detail-mapper.js';

function meta(overrides: Partial<HttpResponseMeta> = {}): HttpResponseMeta {
  return {
    endpoint: 'GET https://api.congress.gov/v3/bill/119/hr/1',
    status: 200,
    headers: {},
    fetchedAt: '2026-09-26T12:00:00.000Z',
    bodySha256: null,
    bodyBytes: 0,
    attempts: 1,
    totalDurationMs: 0,
    ...overrides,
  };
}

function detail(overrides: Partial<BillDetail> = {}): BillDetail {
  return {
    congress: 119,
    type: 'HR',
    number: '1',
    title: 'A bill to do a thing',
    introducedDate: '2025-01-15',
    policyArea: { name: 'Health' },
    latestAction: { actionDate: '2026-01-01', text: 'Referred to committee' },
    legislationUrl: 'https://www.congress.gov/bill/119th-congress/house-bill/1',
    sponsors: [{ bioguideId: 'B001307', fullName: 'Jim Baird', state: 'IN', party: 'R' }],
    cosponsors: null,
    actions: null,
    textVersions: null,
    summaries: null,
    updateDate: '2026-01-01T00:00:00Z',
    updateDateIncludingText: '2026-01-01T00:00:00Z',
    ...overrides,
  };
}

const KEY: BillKey = { congress: 119, type: 'hr', number: 1 };
const CONTEXT = {
  sessionId: 'session-119',
  legislatorIds: new Map<string, string>(),
  stateCode: 'IN',
};

function bundle(overrides: Partial<HydrationBundle> = {}): HydrationBundle {
  return {
    key: KEY,
    detail: { value: detail(), meta: meta() },
    cosponsors: [],
    actions: [],
    textVersions: [],
    summaries: [],
    ...overrides,
  };
}

describe('mapHydratedBill: identity guards', () => {
  it('rejects a detail whose type is outside the eight known bill types', () => {
    const failing = bundle({ detail: { value: detail({ type: 'ZZZ' }), meta: meta() } });
    expect(() => mapHydratedBill(failing, CONTEXT)).toThrow(SourceDataError);
    try {
      mapHydratedBill(failing, CONTEXT);
    } catch (error) {
      expect(error).toMatchObject({ entity: 'bill', key: '119-hr-1' });
    }
  });

  it('rejects a detail that names a different bill number than requested', () => {
    const failing = bundle({ detail: { value: detail({ number: '2' }), meta: meta() } });
    expect(() => mapHydratedBill(failing, CONTEXT)).toThrow(/detail describes 119-HR-2/);
  });
});

describe('mapHydratedBill: absent fields the mapper must tolerate', () => {
  it('handles latestAction being entirely absent', () => {
    const record = mapHydratedBill(
      bundle({ detail: { value: detail({ latestAction: null }), meta: meta() } }),
      CONTEXT,
    );
    expect(record.bill.latestActionOn).toBeNull();
    expect(record.bill.latestActionText).toBeNull();
  });

  it('produces no cosponsor drafts, and no crash, when the bundle carries none (the detail had no container)', () => {
    const record = mapHydratedBill(bundle({ cosponsors: [] }), CONTEXT);
    expect(record.sponsorships.every((row) => row.role === 'sponsor')).toBe(true);
  });

  it('defers a summary that has no version to attach to (versions is empty), counted not stored', () => {
    const summary: BillSummaryItem = {
      versionCode: '00',
      actionDate: '2025-01-15',
      actionDesc: 'Introduced in House',
      updateDate: '2025-01-16T00:00:00Z',
      text: '<p>Summary text.</p>',
    };
    const record = mapHydratedBill(bundle({ summaries: [summary] }), CONTEXT);
    expect(record.crsSummaries).toEqual([]);
    expect(record.deferredSummaryCount).toBe(1);
  });
});

describe('mapHydratedBill: Indiana-only sponsorships, with unresolved rows kept', () => {
  it('drops a non-Indiana sponsor entirely, without counting them as unresolved', () => {
    const record = mapHydratedBill(
      bundle({
        detail: {
          value: detail({
            sponsors: [
              { bioguideId: 'B001307', fullName: 'Jim Baird', state: 'IN' },
              { bioguideId: 'X999999', fullName: 'Someone Else', state: 'OH' },
            ],
          }),
          meta: meta(),
        },
      }),
      { ...CONTEXT, legislatorIds: new Map([['B001307', 'legislator-baird']]) },
    );
    expect(record.sponsorships).toHaveLength(1);
    expect(record.sponsorships[0]?.legislatorId).toBe('legislator-baird');
    expect(record.unresolvedCount).toBe(0);
  });

  it('keeps an Indiana sponsor whose bioguide is not a legislator yet, with a null id and a count', () => {
    const record = mapHydratedBill(bundle(), { ...CONTEXT, legislatorIds: new Map() });
    expect(record.sponsorships).toEqual([
      expect.objectContaining({ legislatorId: null, sponsorName: 'Jim Baird', role: 'sponsor' }),
    ]);
    expect(record.unresolvedCount).toBe(1);
  });

  it('keeps a withdrawn Indiana cosponsor (with withdrawn_on), filtering out non-Indiana cosponsors', () => {
    const cosponsors: BillCosponsor[] = [
      {
        bioguideId: 'S001188',
        fullName: 'Todd Young',
        state: 'IN',
        sponsorshipDate: '2025-02-01',
        sponsorshipWithdrawnDate: '2025-03-01',
        isOriginalCosponsor: false,
      },
      {
        bioguideId: 'Z999999',
        fullName: 'Someone Else',
        state: 'CA',
        sponsorshipDate: '2025-02-01',
        sponsorshipWithdrawnDate: null,
        isOriginalCosponsor: false,
      },
    ];
    const record = mapHydratedBill(bundle({ cosponsors }), {
      ...CONTEXT,
      legislatorIds: new Map([['S001188', 'legislator-young']]),
    });
    const rows = record.sponsorships.filter((row) => row.role === 'cosponsor');
    expect(rows).toEqual([
      expect.objectContaining({
        legislatorId: 'legislator-young',
        withdrawnOn: '2025-03-01',
        sourceKey: 'cosponsor:S001188:2025-02-01',
      }),
    ]);
  });
});

describe('mapHydratedBill: GovInfo URL derivation for hjres and sconres', () => {
  it.each([
    [
      'hjres',
      'HJRES',
      5,
      'https://www.congress.gov/119/bills/hjres5/BILLS-119hjres5ih.htm',
      'BILLS-119hjres5ih',
      'ih',
    ],
    [
      'sconres',
      'SCONRES',
      12,
      'https://www.congress.gov/119/bills/sconres12/BILLS-119sconres12es.htm',
      'BILLS-119sconres12es',
      'es',
    ],
  ] as const)(
    'derives the GovInfo text_url for a %s bill from its /text format URL',
    (code, apiCode, number, formatUrl, packageId, versionCode) => {
      const key: BillKey = { congress: 119, type: code, number };
      const textVersions: BillTextVersion[] = [
        {
          type: 'Introduced',
          date: '2026-01-01T00:00:00-05:00',
          formats: [{ type: 'Formatted Text', url: formatUrl }],
        },
      ];
      const record = mapHydratedBill(
        {
          key,
          detail: { value: detail({ type: apiCode, number: String(number) }), meta: meta() },
          cosponsors: [],
          actions: [],
          textVersions,
          summaries: [],
        },
        CONTEXT,
      );
      expect(record.versions).toEqual([
        expect.objectContaining({
          sourceKey: versionCode,
          textUrl: `https://api.govinfo.gov/packages/${packageId}/htm`,
        }),
      ]);
    },
  );

  it('throws SourceDataError when a text format URL names a different bill', () => {
    const textVersions: BillTextVersion[] = [
      {
        type: 'Introduced',
        date: null,
        formats: [{ type: 'PDF', url: 'https://x/BILLS-119hr2ih.pdf' }],
      },
    ];
    expect(() => mapHydratedBill(bundle({ textVersions }), CONTEXT)).toThrow(SourceDataError);
  });

  it('rejects duplicate version source keys (would silently collide in replaceChildSet)', () => {
    const textVersions: BillTextVersion[] = [
      {
        type: 'Introduced',
        date: null,
        formats: [{ type: 'PDF', url: 'https://x/BILLS-119hr1ih.pdf' }],
      },
      {
        type: 'Introduced (dup)',
        date: null,
        formats: [{ type: 'PDF', url: 'https://x/BILLS-119hr1ih.pdf' }],
      },
    ];
    expect(() => mapHydratedBill(bundle({ textVersions }), CONTEXT)).toThrow(SourceDataError);
  });
});

describe('mapHydratedBill: action mapping, including an Eastern DST-gap time', () => {
  it('rejects an action time that is not a real clock time', () => {
    const actions: BillActionItem[] = [
      { actionDate: '2026-01-01', actionTime: '25:99', text: 'Nonsense time', type: 'Floor' },
    ];
    try {
      mapHydratedBill(bundle({ actions }), CONTEXT);
      expect.unreachable('expected a SourceDataError');
    } catch (error) {
      expect(error).toBeInstanceOf(SourceDataError);
      expect(error).toMatchObject({ entity: 'bill-action' });
    }
  });

  it('resolves a spring-forward-gap action time (2026-03-08 02:30, which does not exist) forward to 03:30 EDT', () => {
    // Documented in eastern-time.ts: a wall time inside the gap resolves to the later, valid clock
    // reading — 07:30Z, i.e. 03:30 EDT — rather than throwing or silently picking the wrong side.
    const actions: BillActionItem[] = [
      { actionDate: '2026-03-08', actionTime: '02:30', text: 'Floor consideration', type: 'Floor' },
    ];
    const record = mapHydratedBill(bundle({ actions }), CONTEXT);
    expect(record.actions[0]?.actedAt).toEqual(new Date('2026-03-08T07:30:00Z'));
  });

  it('classifies chamber by source-system code, and null for the Library of Congress (9)', () => {
    const actions: BillActionItem[] = [
      { actionDate: '2026-01-01', text: 'House floor', sourceSystem: { code: 1, name: 'House' } },
      {
        actionDate: '2026-01-01',
        text: 'Senate floor',
        sourceSystem: { code: '0', name: 'Senate' },
      },
      {
        actionDate: '2026-01-01',
        text: 'LOC record',
        sourceSystem: { code: 9, name: 'Library of Congress' },
      },
      { actionDate: '2026-01-01', text: 'No system at all' },
    ];
    const record = mapHydratedBill(bundle({ actions }), CONTEXT);
    expect(record.actions.map((row) => row.chamber)).toEqual(['house', 'senate', null, null]);
  });
});

describe('actionChamber: falls back to the source-system name only when there is no code at all', () => {
  it('has exactly the documented code table', () => {
    expect(ACTION_SOURCE_SYSTEM_CHAMBERS).toEqual({
      '0': 'senate',
      '1': 'house',
      '2': 'house',
      '9': null,
    });
  });

  it.each([
    // Schema comment: "Senate actions carry sourceSystem: { name: 'Senate' } without a code."
    [{ code: undefined, name: 'Senate committee action' }, 'senate'],
    [{ code: undefined, name: 'House committee action' }, 'house'],
    [{ code: undefined, name: undefined }, null],
    // A *present* but unrecognised code is null outright: the name is never consulted as a
    // second chance, so an unexpected numeric code cannot be silently reinterpreted by name.
    [{ code: '7', name: 'Senate' }, null],
  ] as const)('%o → %s', (sourceSystem, expected) => {
    expect(actionChamber({ actionDate: '2026-01-01', text: 'x', sourceSystem })).toBe(expected);
  });
});

describe('actionClassification', () => {
  it.each([
    ['BecameLaw', ['became-law']],
    ['IntroReferral', ['intro-referral']],
    ['Floor', ['floor']],
    [null, []],
    ['', []],
  ] as const)('%s → %s', (type, expected) => {
    expect(actionClassification(type)).toEqual(expected);
  });
});

describe('actionSourceKeys', () => {
  it('gives repeats of the same content the same 16-hex prefix, suffixed #2, #3, in source order', () => {
    const action = (text: string): BillActionItem => ({ actionDate: '2026-01-01', text });
    const keys = actionSourceKeys([action('Referred'), action('Referred'), action('Passed')]);
    expect(keys[0]).toMatch(/^[0-9a-f]{16}$/);
    expect(keys[1]).toBe(`${keys[0]}#2`);
    expect(keys[2]).not.toBe(keys[0]);
    expect(new Set(keys).size).toBe(3);
  });
});
