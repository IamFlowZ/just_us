/**
 * Acceptance tests for the pure renderers, derived from design §3.9/§4.1 step 6 (the documented
 * text and JSON shapes) and the card's "--json shape" acceptance criterion. No I/O: every
 * LookupReport here is hand-built from the public assemble/resolve types, independent of the
 * implementer's own render-lookup-report.test.ts.
 */
import { createSecret } from '@just-us/shared';
import { describe, expect, it } from 'vitest';
import type { DistrictResolution, ResolutionMiss } from '../districts/resolve-districts.js';
import {
  assembleLegislatorLookup,
  type CurrentLegislator,
  type DistrictsBySeat,
} from '../lookup/assemble-legislator-lookup.js';
import type { AddressLookup } from '../lookup/lookup-legislators.js';
import type { RecentSponsorship, RecentVotePosition } from '../lookup/recent-activity.js';
import { withoutGuidanceExamples } from '../testing/lookup-command-harness.js';
import { LOOKUP_USAGE, type LookupArgumentsProblem } from './lookup-arguments.js';
import {
  type LegislatorActivity,
  type LookupReport,
  renderArgumentsProblemText,
  renderLookupReportJson,
  renderLookupReportText,
  renderMissJson,
  renderMissText,
  renderRosterWarnings,
} from './render-lookup-report.js';

/** The element at `index`, or a clear failure instead of a silent `undefined` (no non-null assertions). */
function at<T>(array: ReadonlyArray<T>, index: number): T {
  const value = array[index];
  if (value === undefined) {
    throw new Error(`Expected an element at index ${index}, but the array has ${array.length}`);
  }
  return value;
}

const ASOF_DATE = '2026-09-27';
const CYCLE = '2022';
const MATCHED_ADDRESS_TEXT = '200 W WASHINGTON ST, INDIANAPOLIS, IN, 46204';

const DISTRICTS: DistrictsBySeat = {
  congressional: {
    id: 'district-cd-07',
    code: 'IN-CD-07',
    name: "Indiana's 7th congressional district",
    level: 'federal',
    chamber: 'house',
    number: 7,
    censusGeoid: '1807',
    cycle: CYCLE,
  },
  usSenate: {
    id: 'district-us-sen',
    code: 'IN-US-SEN',
    name: 'Indiana (statewide, U.S. Senate)',
    level: 'federal',
    chamber: 'senate',
    number: null,
    censusGeoid: null,
    cycle: CYCLE,
  },
  stateSenate: {
    id: 'district-sd-46',
    code: 'IN-SD-46',
    name: 'Indiana Senate District 46',
    level: 'state',
    chamber: 'senate',
    number: 46,
    censusGeoid: '18046',
    cycle: CYCLE,
  },
  stateHouse: {
    id: 'district-hd-97',
    code: 'IN-HD-97',
    name: 'Indiana House District 97',
    level: 'state',
    chamber: 'house',
    number: 97,
    censusGeoid: '18097',
    cycle: CYCLE,
  },
};

function legislator(
  input: Partial<CurrentLegislator> & { readonly legislatorId: string },
): CurrentLegislator {
  return {
    slug: input.legislatorId,
    displayName: `Legislator ${input.legislatorId}`,
    party: 'Democratic',
    level: 'federal',
    chamber: 'house',
    termStartOn: '2025-01-03',
    termEndOn: null,
    ...input,
  };
}

function resolutionFor(districts: DistrictsBySeat): DistrictResolution {
  return {
    districts: {
      congressional: districts.congressional.code,
      usSenate: districts.usSenate.code,
      stateSenate: districts.stateSenate.code,
      stateHouse: districts.stateHouse.code,
      censusGeoids: { congressional: '1807', stateSenate: '18046', stateHouse: '18097' },
      mapVintage: { congressNumber: 120, stateSenateMapYear: 2026, stateHouseMapYear: 2026 },
    },
    matchedAddress: createSecret('matched-address', MATCHED_ADDRESS_TEXT),
    benchmark: 'current',
  };
}

function fullRosterLookup(): AddressLookup {
  const legislatorsByDistrictId = new Map([
    ['district-cd-07', [legislator({ legislatorId: 'rep' })]],
    [
      'district-us-sen',
      [
        legislator({ legislatorId: 'sen-senior', chamber: 'senate', party: 'Republican' }),
        legislator({ legislatorId: 'sen-junior', chamber: 'senate', party: 'Republican' }),
      ],
    ],
    [
      'district-sd-46',
      [legislator({ legislatorId: 'state-sen', level: 'state', chamber: 'senate' })],
    ],
    [
      'district-hd-97',
      [legislator({ legislatorId: 'state-rep', level: 'state', chamber: 'house' })],
    ],
  ]);
  return {
    resolution: resolutionFor(DISTRICTS),
    legislators: assembleLegislatorLookup({
      districts: DISTRICTS,
      legislatorsByDistrictId,
      asOfDate: ASOF_DATE,
      cycle: CYCLE,
    }),
  };
}

function vacantHouseLookup(): AddressLookup {
  const legislatorsByDistrictId = new Map([
    ['district-cd-07', [legislator({ legislatorId: 'rep' })]],
    [
      'district-us-sen',
      [
        legislator({ legislatorId: 'sen-senior', chamber: 'senate' }),
        legislator({ legislatorId: 'sen-junior', chamber: 'senate' }),
      ],
    ],
    [
      'district-sd-46',
      [legislator({ legislatorId: 'state-sen', level: 'state', chamber: 'senate' })],
    ],
    // stateHouse deliberately absent from the map: a vacancy.
  ]);
  return {
    resolution: resolutionFor(DISTRICTS),
    legislators: assembleLegislatorLookup({
      districts: DISTRICTS,
      legislatorsByDistrictId,
      asOfDate: ASOF_DATE,
      cycle: CYCLE,
    }),
  };
}

const SPONSORSHIP: RecentSponsorship = {
  billIdentifier: 'H.R. 1234',
  billTitle: 'A bill about something',
  billSlug: 'hr-1234-119',
  role: 'sponsor',
  isPrimary: true,
  activityOn: '2026-07-14',
};

const VOTE: RecentVotePosition = {
  votedOn: '2026-09-24',
  chamber: 'house',
  question: 'On Passage',
  result: 'Passed',
  option: 'yes',
  billIdentifier: 'H.R. 5678',
  billTitle: 'Another bill',
};

/** The documented §4.1 step 6 JSON shape, typed explicitly (not Record<string, unknown>) so
 * property access below is plain, checked dot notation rather than an index-signature probe. */
interface RenderedLegislatorJson {
  readonly slug: string;
  readonly name: string;
  readonly party: string | null;
  readonly level: string;
  readonly chamber: string;
  readonly termStartOn: string;
  readonly termEndOn: string | null;
  readonly recentSponsorships?: ReadonlyArray<RecentSponsorship>;
  readonly recentVotes?: ReadonlyArray<RecentVotePosition>;
}
interface RenderedDistrictJson {
  readonly seat: string;
  readonly code: string;
  readonly name: string;
  readonly censusGeoid: string | null;
  readonly seatCount: number;
  readonly legislators: ReadonlyArray<RenderedLegislatorJson>;
}
interface RenderedLookupJson {
  readonly outcome: string;
  readonly matchedAddress: string;
  readonly benchmark: string;
  readonly asOfDate: string;
  readonly cycle: string;
  readonly mapVintage: {
    readonly congressNumber: number;
    readonly stateSenateMapYear: number;
    readonly stateHouseMapYear: number;
  };
  readonly rosterComplete: boolean;
  readonly districts: ReadonlyArray<RenderedDistrictJson>;
}

describe('renderLookupReportJson (design §4.1 step 6 shape; "--json" acceptance criterion)', () => {
  it('produces one JSON document with exactly the documented top-level shape', () => {
    const activityByLegislatorId = new Map<string, LegislatorActivity>([
      ['rep', { sponsorships: [SPONSORSHIP], votePositions: [VOTE] }],
    ]);
    const report: LookupReport = { lookup: fullRosterLookup(), activityByLegislatorId };
    const text = renderLookupReportJson(report);
    expect(text.endsWith('\n')).toBe(true);
    const document = JSON.parse(text) as RenderedLookupJson;
    expect(Object.keys(document).sort()).toEqual(
      [
        'asOfDate',
        'benchmark',
        'cycle',
        'districts',
        'mapVintage',
        'matchedAddress',
        'outcome',
        'rosterComplete',
      ].sort(),
    );
    expect(document.outcome).toBe('resolved');
    expect(document.matchedAddress).toBe(MATCHED_ADDRESS_TEXT);
    expect(document.benchmark).toBe('current');
    expect(document.asOfDate).toBe(ASOF_DATE);
    expect(document.cycle).toBe(CYCLE);
    expect(document.mapVintage).toEqual({
      congressNumber: 120,
      stateSenateMapYear: 2026,
      stateHouseMapYear: 2026,
    });
    expect(document.rosterComplete).toBe(true);
    const { districts } = document;
    expect(districts).toHaveLength(4);
    expect(districts.map((d) => d.seat)).toEqual([
      'congressional',
      'usSenate',
      'stateSenate',
      'stateHouse',
    ]);
    expect(districts.map((d) => d.code)).toEqual(['IN-CD-07', 'IN-US-SEN', 'IN-SD-46', 'IN-HD-97']);
    for (const district of districts) {
      expect(Object.keys(district).sort()).toEqual(
        ['censusGeoid', 'code', 'legislators', 'name', 'seat', 'seatCount'].sort(),
      );
    }
    const usSenateDistrict = at(districts, 1);
    expect(usSenateDistrict.seatCount).toBe(2);
    expect(usSenateDistrict.legislators).toHaveLength(2);

    const repLegislator = at(at(districts, 0).legislators, 0);
    expect(Object.keys(repLegislator).sort()).toEqual(
      [
        'chamber',
        'level',
        'name',
        'party',
        'recentSponsorships',
        'recentVotes',
        'slug',
        'termEndOn',
        'termStartOn',
      ].sort(),
    );
    expect(repLegislator.recentSponsorships).toEqual([SPONSORSHIP]);
    expect(repLegislator.recentVotes).toEqual([VOTE]);
  });

  it('omits recentSponsorships/recentVotes entirely (not empty arrays) when activity was not loaded (--limit 0)', () => {
    const report: LookupReport = { lookup: fullRosterLookup(), activityByLegislatorId: new Map() };
    const document = JSON.parse(renderLookupReportJson(report)) as {
      districts: ReadonlyArray<{ legislators: ReadonlyArray<Record<string, unknown>> }>;
    };
    for (const district of document.districts) {
      for (const legislatorJson of district.legislators) {
        expect(legislatorJson).not.toHaveProperty('recentSponsorships');
        expect(legislatorJson).not.toHaveProperty('recentVotes');
      }
    }
  });

  it('rosterComplete is false, and the vacant seat lists zero legislators, for a vacancy', () => {
    const report: LookupReport = { lookup: vacantHouseLookup(), activityByLegislatorId: new Map() };
    const document = JSON.parse(renderLookupReportJson(report)) as {
      rosterComplete: boolean;
      districts: ReadonlyArray<{ code: string; legislators: unknown[] }>;
    };
    expect(document.rosterComplete).toBe(false);
    const houseDistrict = document.districts.find((d) => d.code === 'IN-HD-97');
    expect(houseDistrict?.legislators).toEqual([]);
  });
});

describe('renderLookupReportText (human-readable; must reveal the matched address exactly once)', () => {
  it('shows the confirmation line once and every district code with its name', () => {
    const report: LookupReport = { lookup: fullRosterLookup(), activityByLegislatorId: new Map() };
    const text = renderLookupReportText(report);
    const matches = text.split(MATCHED_ADDRESS_TEXT).length - 1;
    expect(matches).toBe(1);
    expect(text).toContain(`Census matched (current address list): ${MATCHED_ADDRESS_TEXT}`);
    for (const district of Object.values(DISTRICTS)) {
      expect(text).toContain(district.code);
    }
  });

  it('renders "none on record" for a vacant seat instead of omitting it', () => {
    const report: LookupReport = { lookup: vacantHouseLookup(), activityByLegislatorId: new Map() };
    const text = renderLookupReportText(report);
    expect(text).toMatch(/none on record.*IN-HD-97|IN-HD-97.*none on record/s);
  });

  it('shows no Sponsored/Voted section at all when activity was not loaded (--limit 0)', () => {
    const report: LookupReport = { lookup: fullRosterLookup(), activityByLegislatorId: new Map() };
    const text = renderLookupReportText(report);
    expect(text).not.toContain('Sponsored');
    expect(text).not.toContain('Voted');
  });

  it('shows Sponsored/Voted lines, or "none on record" per category, when activity was loaded', () => {
    const activityByLegislatorId = new Map<string, LegislatorActivity>([
      ['rep', { sponsorships: [], votePositions: [VOTE] }],
    ]);
    const report: LookupReport = { lookup: fullRosterLookup(), activityByLegislatorId };
    const text = renderLookupReportText(report);
    expect(text).toContain('Sponsored');
    expect(text).toContain('none on record');
    expect(text).toContain('Voted');
    expect(text).toContain('H.R. 5678');
  });
});

describe('renderRosterWarnings', () => {
  it('is empty for a complete roster', () => {
    expect(renderRosterWarnings(fullRosterLookup().legislators)).toEqual([]);
  });

  it('names the exact district and expected/found counts for a vacancy', () => {
    const warnings = renderRosterWarnings(vacantHouseLookup().legislators);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain('IN-HD-97');
    expect(warnings[0]).toContain('expected 1');
    expect(warnings[0]).toContain('found 0');
  });
});

const RESOLUTION_MISSES: ReadonlyArray<ResolutionMiss> = [
  { kind: 'no-match', benchmarksTried: ['current', 'census2020'] },
  { kind: 'ambiguous', matchCount: 7, benchmark: 'current' },
  { kind: 'outside-indiana', stateFips: '39', benchmark: 'current' },
  { kind: 'placeholder-district', seat: 'stateHouse', censusGeoid: '18ZZZ', benchmark: 'current' },
  {
    kind: 'layer-missing',
    seat: 'congressional',
    presentLayerKeys: ['2026 State Legislative Districts - Upper'],
    benchmark: 'current',
  },
];

describe('renderMissText / renderMissJson (one branch per outcome, never an address fragment)', () => {
  it.each(RESOLUTION_MISSES)(
    'renderMissText covers $kind with distinguishable, address-free wording',
    (miss) => {
      const text = renderMissText(miss);
      expect(text.length).toBeGreaterThan(0);
      // The no-match guidance's two fixed public examples are its only address-like text.
      expect(withoutGuidanceExamples(text).toLowerCase()).not.toMatch(
        /washington|46204|indianapolis/,
      );
    },
  );

  it.each(RESOLUTION_MISSES)('renderMissJson({$kind}) is {"outcome": kind, ...fields}', (miss) => {
    const { kind, ...fields } = miss;
    const parsed = JSON.parse(renderMissJson(miss)) as Record<string, unknown>;
    expect(parsed).toEqual({ outcome: kind, ...fields });
  });

  it('renderMissText for invalid-address distinguishes empty from too-long', () => {
    expect(renderMissText({ kind: 'invalid-address', reason: 'empty', maxLength: 100 })).toMatch(
      /empty/i,
    );
    expect(renderMissText({ kind: 'invalid-address', reason: 'too-long', maxLength: 100 })).toMatch(
      /100/,
    );
  });

  it('every miss kind produces a distinct message (no accidental fallthrough to one generic string)', () => {
    const texts = new Set(RESOLUTION_MISSES.map((miss) => renderMissText(miss)));
    expect(texts.size).toBe(RESOLUTION_MISSES.length);
  });
});

describe('renderArgumentsProblemText (usage problems never echo argv)', () => {
  const PROBLEMS: ReadonlyArray<Exclude<LookupArgumentsProblem, { readonly kind: 'help' }>> = [
    { kind: 'usage', reason: 'missing-address' },
    { kind: 'usage', reason: 'unknown-option' },
    { kind: 'usage', reason: 'invalid-limit' },
    { kind: 'invalid-address', reason: 'empty', maxLength: 100 },
    { kind: 'invalid-address', reason: 'too-long', maxLength: 100 },
  ];

  it.each(PROBLEMS)('always ends with LOOKUP_USAGE for $kind/$reason', (problem) => {
    const text = renderArgumentsProblemText(problem);
    expect(text).toContain(LOOKUP_USAGE);
  });

  it('never contains a plausible argv fragment such as a flag name or dash-word', () => {
    for (const problem of PROBLEMS) {
      expect(renderArgumentsProblemText(problem)).not.toMatch(/--\w+ value|-Apt/);
    }
  });
});
