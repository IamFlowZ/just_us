import { createSecret } from '@just-us/shared';
import { describe, expect, it } from 'vitest';
import type { InvalidAddressInput } from '../address-input.js';
import { MATCHED_ADDRESS_SECRET_LABEL } from '../census/geocoder-response-schema.js';
import type { ResolutionMiss } from '../districts/resolve-districts.js';
import {
  assembleLegislatorLookup,
  type CurrentLegislator,
  type DistrictsBySeat,
} from '../lookup/assemble-legislator-lookup.js';
import type { AddressLookup } from '../lookup/lookup-legislators.js';
import { MAX_RECENT_ACTIVITY_LIMIT } from '../lookup/recent-activity.js';
import { GEOCODER_FIXTURE_ADDRESSES } from '../testing/geocoder-fixture-addresses.js';
import { withoutGuidanceExamples } from '../testing/lookup-command-harness.js';
import { LOOKUP_USAGE } from './lookup-arguments.js';
import {
  type LegislatorActivity,
  type LookupReport,
  NO_MATCH_EXAMPLE_ADDRESS,
  NO_MATCH_EXAMPLE_INTERSECTION,
  NO_MATCH_GUIDANCE_EXAMPLES,
  renderArgumentsProblemText,
  renderLookupReportJson,
  renderLookupReportText,
  renderMissJson,
  renderMissText,
  renderRosterWarnings,
} from './render-lookup-report.js';

const MATCHED = '200 W WASHINGTON ST, INDIANAPOLIS, IN, 46204';

const DISTRICTS: DistrictsBySeat = {
  congressional: {
    id: 'd-cd',
    code: 'IN-CD-07',
    name: "Indiana's 7th congressional district",
    level: 'federal',
    chamber: 'house',
    number: 7,
    censusGeoid: '1807',
    cycle: '2022',
  },
  usSenate: {
    id: 'd-sen',
    code: 'IN-US-SEN',
    name: 'Indiana (statewide, U.S. Senate)',
    level: 'federal',
    chamber: 'senate',
    number: null,
    censusGeoid: null,
    cycle: '2022',
  },
  stateSenate: {
    id: 'd-sd',
    code: 'IN-SD-46',
    name: 'Indiana Senate District 46',
    level: 'state',
    chamber: 'senate',
    number: 46,
    censusGeoid: '18046',
    cycle: '2022',
  },
  stateHouse: {
    id: 'd-hd',
    code: 'IN-HD-97',
    name: 'Indiana House District 97',
    level: 'state',
    chamber: 'house',
    number: 97,
    censusGeoid: '18097',
    cycle: '2022',
  },
};

function legislator(
  legislatorId: string,
  displayName: string,
  overrides: Partial<CurrentLegislator> = {},
): CurrentLegislator {
  return {
    legislatorId,
    slug: legislatorId,
    displayName,
    party: 'Democratic',
    level: 'state',
    chamber: 'house',
    termStartOn: '2025-01-03',
    termEndOn: null,
    ...overrides,
  };
}

const FULL_ROSTER = new Map<string, ReadonlyArray<CurrentLegislator>>([
  ['d-cd', [legislator('rep', 'Rep Seven', { level: 'federal' })]],
  [
    'd-sen',
    [
      legislator('sen-a', 'Senator A', {
        level: 'federal',
        chamber: 'senate',
        party: 'Republican',
      }),
      legislator('sen-b', 'Senator B', {
        level: 'federal',
        chamber: 'senate',
        party: 'Republican',
        termStartOn: '2023-01-03',
      }),
    ],
  ],
  ['d-sd', [legislator('sd', 'State Senator', { chamber: 'senate' })]],
  ['d-hd', [legislator('hd', 'State Rep', { party: null })]],
]);

function addressLookup(
  roster: ReadonlyMap<string, ReadonlyArray<CurrentLegislator>>,
): AddressLookup {
  return {
    resolution: {
      districts: {
        congressional: 'IN-CD-07',
        usSenate: 'IN-US-SEN',
        stateSenate: 'IN-SD-46',
        stateHouse: 'IN-HD-97',
        censusGeoids: { congressional: '1807', stateSenate: '18046', stateHouse: '18097' },
        mapVintage: { congressNumber: 120, stateSenateMapYear: 2026, stateHouseMapYear: 2026 },
      },
      matchedAddress: createSecret(MATCHED_ADDRESS_SECRET_LABEL, MATCHED),
      benchmark: 'current',
    },
    legislators: assembleLegislatorLookup({
      districts: DISTRICTS,
      legislatorsByDistrictId: roster,
      asOfDate: '2026-09-27',
      cycle: '2022',
    }),
  };
}

const REP_ACTIVITY: LegislatorActivity = {
  sponsorships: [
    {
      billIdentifier: 'H.R. 1234',
      billTitle: 'Example Act',
      billSlug: 'hr-1234-119',
      role: 'sponsor',
      isPrimary: true,
      activityOn: '2026-07-14',
    },
    {
      billIdentifier: 'H.R. 99',
      billTitle: 'Undated Act',
      billSlug: 'hr-99-119',
      role: 'cosponsor',
      isPrimary: false,
      activityOn: null,
    },
  ],
  votePositions: [
    {
      votedOn: '2026-09-24',
      chamber: 'house',
      question: 'On Passage',
      result: 'Passed',
      option: 'yes',
      billIdentifier: 'H.R. 5678',
      billTitle: 'Another Act',
    },
    {
      votedOn: '2026-09-20',
      chamber: 'house',
      question: 'On Motion to Adjourn',
      result: 'Failed',
      option: 'not_voting',
      billIdentifier: null,
      billTitle: null,
    },
  ],
};
const NO_ACTIVITY: LegislatorActivity = { sponsorships: [], votePositions: [] };

function withActivity(lookup: AddressLookup): LookupReport {
  const ids = ['rep', 'sen-a', 'sen-b', 'sd', 'hd'];
  return {
    lookup,
    activityByLegislatorId: new Map(
      ids.map((id) => [id, id === 'rep' ? REP_ACTIVITY : NO_ACTIVITY]),
    ),
  };
}

describe('renderLookupReportText', () => {
  it('renders the confirmation, the four districts and five legislators with their activity', () => {
    const text = renderLookupReportText(withActivity(addressLookup(FULL_ROSTER)));
    expect(text).toBe(
      [
        `Census matched (current address list): ${MATCHED}`,
        '  Not your address? Re-run with the street, city, and ZIP code.',
        '',
        'Districts (map cycle 2022; Census layers: 120th Congress, 2026 state legislative)',
        "  IN-CD-07   Indiana's 7th congressional district",
        '  IN-US-SEN  Indiana (statewide, U.S. Senate)',
        '  IN-SD-46   Indiana Senate District 46',
        '  IN-HD-97   Indiana House District 97',
        '',
        'Legislators on 2026-09-27',
        '  Rep Seven (Democratic) · U.S. House · IN-CD-07',
        '    Sponsored  2026-07-14  H.R. 1234  Example Act  (sponsor)',
        '               undated     H.R. 99  Undated Act  (cosponsor)',
        '    Voted      2026-09-24  Yes  On Passage · H.R. 5678 Another Act · Passed',
        '               2026-09-20  Not voting  On Motion to Adjourn · Failed',
        '  Senator A (Republican) · U.S. Senate · IN-US-SEN',
        '    Sponsored  none on record',
        '    Voted      none on record',
        '  Senator B (Republican) · U.S. Senate · IN-US-SEN',
        '    Sponsored  none on record',
        '    Voted      none on record',
        '  State Senator (Democratic) · Indiana Senate · IN-SD-46',
        '    Sponsored  none on record',
        '    Voted      none on record',
        '  State Rep · Indiana House · IN-HD-97',
        '    Sponsored  none on record',
        '    Voted      none on record',
        '',
      ].join('\n'),
    );
    expect(text.split(MATCHED)).toHaveLength(2);
  });

  it('shows a vacancy as none on record', () => {
    const vacancy = new Map(FULL_ROSTER);
    vacancy.delete('d-hd');
    const text = renderLookupReportText(withActivity(addressLookup(vacancy)));
    expect(text).toContain('  none on record · Indiana House · IN-HD-97\n');
    expect(text).not.toContain('State Rep ·');
  });

  it('renders no activity lines at all with --limit 0 (empty activity map)', () => {
    const text = renderLookupReportText({
      lookup: addressLookup(FULL_ROSTER),
      activityByLegislatorId: new Map(),
    });
    expect(text).not.toContain('Sponsored');
    expect(text).not.toContain('Voted');
    expect(text.match(/ · (U\.S\.|Indiana) (House|Senate) · /g)).toHaveLength(5);
  });

  it('names differing legislative map years separately', () => {
    const lookup = addressLookup(FULL_ROSTER);
    const drifted: AddressLookup = {
      ...lookup,
      resolution: {
        ...lookup.resolution,
        districts: {
          ...lookup.resolution.districts,
          mapVintage: { congressNumber: 121, stateSenateMapYear: 2028, stateHouseMapYear: 2026 },
        },
      },
    };
    expect(
      renderLookupReportText({ lookup: drifted, activityByLegislatorId: new Map() }),
    ).toContain('Census layers: 121st Congress, 2028 state senate, 2026 state house)');
  });
});

describe('renderLookupReportJson', () => {
  it('renders one JSON document in the documented shape', () => {
    const json = renderLookupReportJson(withActivity(addressLookup(FULL_ROSTER)));
    expect(json.endsWith('\n')).toBe(true);
    expect(json.trimEnd().includes('\n')).toBe(false);
    const document = JSON.parse(json);
    expect(document).toMatchObject({
      outcome: 'resolved',
      matchedAddress: MATCHED,
      benchmark: 'current',
      asOfDate: '2026-09-27',
      cycle: '2022',
      mapVintage: { congressNumber: 120, stateSenateMapYear: 2026, stateHouseMapYear: 2026 },
      rosterComplete: true,
    });
    expect(document.districts.map((district: { code: string }) => district.code)).toEqual([
      'IN-CD-07',
      'IN-US-SEN',
      'IN-SD-46',
      'IN-HD-97',
    ]);
    expect(document.districts[0]).toEqual({
      seat: 'congressional',
      code: 'IN-CD-07',
      name: "Indiana's 7th congressional district",
      censusGeoid: '1807',
      seatCount: 1,
      legislators: [
        {
          slug: 'rep',
          name: 'Rep Seven',
          party: 'Democratic',
          level: 'federal',
          chamber: 'house',
          termStartOn: '2025-01-03',
          termEndOn: null,
          recentSponsorships: REP_ACTIVITY.sponsorships,
          recentVotes: REP_ACTIVITY.votePositions,
        },
      ],
    });
    expect(document.districts[1].seatCount).toBe(2);
    expect(document.districts[1].legislators).toHaveLength(2);
    expect(json.split(MATCHED)).toHaveLength(2);
  });

  it('leaves out the activity keys with --limit 0 and reports an incomplete roster', () => {
    const vacancy = new Map(FULL_ROSTER);
    vacancy.delete('d-hd');
    const document = JSON.parse(
      renderLookupReportJson({ lookup: addressLookup(vacancy), activityByLegislatorId: new Map() }),
    );
    expect(document.rosterComplete).toBe(false);
    expect(document.districts[3].legislators).toEqual([]);
    expect(Object.keys(document.districts[0].legislators[0])).not.toContain('recentSponsorships');
    expect(Object.keys(document.districts[0].legislators[0])).not.toContain('recentVotes');
  });
});

const NO_MATCH_EVERYWHERE: ResolutionMiss = {
  kind: 'no-match',
  benchmarksTried: ['current', 'census2020'],
};

const ALL_MISSES: ReadonlyArray<ResolutionMiss | InvalidAddressInput> = [
  NO_MATCH_EVERYWHERE,
  { kind: 'ambiguous', matchCount: 3, benchmark: 'current' },
  { kind: 'outside-indiana', stateFips: '39', benchmark: 'current' },
  {
    kind: 'layer-missing',
    seat: 'stateHouse',
    presentLayerKeys: ['120th Congressional Districts', '2026 State Legislative Districts - Upper'],
    benchmark: 'current',
  },
  { kind: 'layer-missing', seat: 'congressional', presentLayerKeys: [], benchmark: 'current' },
  { kind: 'placeholder-district', seat: 'stateSenate', censusGeoid: '18ZZZ', benchmark: 'current' },
  { kind: 'invalid-address', reason: 'empty', maxLength: 100 },
  { kind: 'invalid-address', reason: 'too-long', maxLength: 100 },
];

const FIXTURE_ADDRESS_FRAGMENTS = GEOCODER_FIXTURE_ADDRESSES.flatMap((fixture) => [
  fixture.input.toLowerCase(),
  ...fixture.input
    .toLowerCase()
    .split(/[\s,]+/)
    // Street and city names and ZIP codes; short words ('st', 'in', '200') say nothing alone.
    .filter((word) => word.length > 3),
  ...(fixture.expected.outcome === 'resolved'
    ? [fixture.expected.matchedAddress.toLowerCase()]
    : []),
]);

describe('renderMissText and renderMissJson', () => {
  it.each(ALL_MISSES)('renders $kind without any address fragment', (miss) => {
    for (const rendered of [renderMissText(miss), renderMissJson(miss)]) {
      expect(rendered.endsWith('\n')).toBe(true);
      // The no-match guidance's two fixed public examples are its only address-like text.
      const scanned = withoutGuidanceExamples(rendered).toLowerCase();
      for (const fragment of FIXTURE_ADDRESS_FRAGMENTS) {
        expect(scanned).not.toContain(fragment);
      }
    }
  });

  it('says what the resident can do', () => {
    expect(renderMissText(NO_MATCH_EVERYWHERE)).toContain('no match');
    expect(renderMissText({ kind: 'ambiguous', matchCount: 3, benchmark: 'current' })).toContain(
      'matched 3 places',
    );
    expect(
      renderMissText({ kind: 'outside-indiana', stateFips: '39', benchmark: 'current' }),
    ).toContain('outside Indiana');
    expect(renderMissText(ALL_MISSES[3] ?? NO_MATCH_EVERYWHERE)).toContain(
      'did not return a state house district',
    );
    expect(renderMissText(ALL_MISSES[3] ?? NO_MATCH_EVERYWHERE)).toContain(
      'Layers received: 120th Congressional Districts, 2026 State Legislative Districts - Upper',
    );
    expect(renderMissText(ALL_MISSES[4] ?? NO_MATCH_EVERYWHERE)).toContain(
      'Layers received: (none)',
    );
    expect(renderMissText(ALL_MISSES[5] ?? NO_MATCH_EVERYWHERE)).toContain('GEOID 18ZZZ');
    expect(renderMissText(ALL_MISSES[7] ?? NO_MATCH_EVERYWHERE)).toContain(
      'longer than 100 characters',
    );
  });

  it('renders JSON as the outcome plus the miss fields', () => {
    expect(
      JSON.parse(renderMissJson({ kind: 'ambiguous', matchCount: 3, benchmark: 'current' })),
    ).toEqual({
      outcome: 'ambiguous',
      matchCount: 3,
      benchmark: 'current',
    });
    expect(JSON.parse(renderMissJson(NO_MATCH_EVERYWHERE))).toEqual({
      outcome: 'no-match',
      benchmarksTried: ['current', 'census2020'],
    });
    expect(
      JSON.parse(renderMissJson({ kind: 'invalid-address', reason: 'too-long', maxLength: 100 })),
    ).toEqual({ outcome: 'invalid-address', reason: 'too-long', maxLength: 100 });
  });
});

describe('renderArgumentsProblemText', () => {
  it.each([
    [{ kind: 'usage', reason: 'missing-address' }, 'No address given.'],
    [{ kind: 'usage', reason: 'unknown-option' }, 'Put -- before the address'],
    [
      { kind: 'usage', reason: 'invalid-limit' },
      `--limit takes a whole number from 0 to ${MAX_RECENT_ACTIVITY_LIMIT}.`,
    ],
    [{ kind: 'invalid-address', reason: 'empty', maxLength: 100 }, 'The address is empty.'],
  ] as const)('explains %j and prints the usage', (problem, reason) => {
    const text = renderArgumentsProblemText(problem);
    expect(text).toContain(reason);
    expect(text.endsWith(`${LOOKUP_USAGE}\n`)).toBe(true);
  });
});

describe('renderRosterWarnings', () => {
  it('says nothing for a complete roster', () => {
    expect(renderRosterWarnings(addressLookup(FULL_ROSTER).legislators)).toEqual([]);
  });

  it('points a vacancy at the ingest command that loads it', () => {
    const roster = new Map(FULL_ROSTER);
    roster.delete('d-hd');
    roster.set('d-sen', (FULL_ROSTER.get('d-sen') ?? []).slice(0, 1));
    expect(renderRosterWarnings(addressLookup(roster).legislators)).toEqual([
      'IN-US-SEN: expected 2 current legislators, found 1; has `just ingest federal` run?',
      'IN-HD-97: expected 1 current legislator, found 0; has `just ingest indiana` run?',
    ]);
  });

  it('flags overlapping terms', () => {
    const roster = new Map(FULL_ROSTER);
    roster.set('d-sd', [legislator('sd', 'State Senator'), legislator('sd2', 'Successor')]);
    expect(renderRosterWarnings(addressLookup(roster).legislators)).toEqual([
      'IN-SD-46: expected 1 current legislator, found 2; overlapping terms; check terms.end_on',
    ]);
  });
});

/** The same lookup, located through the 2020 Census address list. */
function fallbackLookup(): AddressLookup {
  const lookup = addressLookup(FULL_ROSTER);
  return { ...lookup, resolution: { ...lookup.resolution, benchmark: 'census2020' } };
}

describe('the matching address list (M1-14 AC 2)', () => {
  it('names the current list on the confirmation line of a Current match', () => {
    const lines = renderLookupReportText(withActivity(addressLookup(FULL_ROSTER))).split('\n');
    expect(lines.slice(0, 3)).toEqual([
      `Census matched (current address list): ${MATCHED}`,
      '  Not your address? Re-run with the street, city, and ZIP code.',
      '',
    ]);
  });

  it('names the 2020 list and explains where the location and the districts came from', () => {
    const text = renderLookupReportText(withActivity(fallbackLookup()));
    expect(text.split('\n').slice(0, 5)).toEqual([
      `Census matched (2020 Census address list): ${MATCHED}`,
      '  The current Census address list has no match for this address. Its location comes from the',
      '  2020 list; its districts come from the current maps.',
      '  Not your address? Re-run with the street, city, and ZIP code.',
      '',
    ]);
    expect(text.split(MATCHED)).toHaveLength(2);
    // The rest of the report is unchanged.
    expect(text.split('\n').slice(5)).toEqual(
      renderLookupReportText(withActivity(addressLookup(FULL_ROSTER)))
        .split('\n')
        .slice(3),
    );
  });

  it('reports the benchmark in --json, right after the matched address', () => {
    for (const [lookup, benchmark] of [
      [addressLookup(FULL_ROSTER), 'current'],
      [fallbackLookup(), 'census2020'],
    ] as const) {
      const document = JSON.parse(
        renderLookupReportJson({ lookup, activityByLegislatorId: new Map() }),
      );
      expect(document.benchmark).toBe(benchmark);
      expect(Object.keys(document).slice(0, 3)).toEqual(['outcome', 'matchedAddress', 'benchmark']);
    }
  });
});

/** The no-match guidance after both lists missed, exactly as the design (§3.8) gives it. */
const NO_MATCH_EVERYWHERE_TEXT = [
  'The Census Geocoder found no match for that address in its current or 2020 Census address lists.',
  'Two things usually help:',
  '  1. Re-enter it with the city, state, and ZIP code, e.g. 200 W Washington St, Indianapolis, IN 46204.',
  "  2. Use a neighbor's house number on your side of the same block, or the nearest intersection,",
  '     e.g. W Washington St & N Capitol Ave, Indianapolis, IN 46204. Check the districts it shows:',
  '     a street can be a district boundary, so an intersection can land on the other side.',
  'PO boxes do not match; use the street address.',
  '',
].join('\n');

const FALLBACK_NOTE =
  'Matched only in the 2020 Census address list; the current list has no match for it.\n';

describe('the no-match guidance (M1-14 AC 7)', () => {
  it('is exactly the designed text after both lists missed', () => {
    expect(renderMissText(NO_MATCH_EVERYWHERE)).toBe(NO_MATCH_EVERYWHERE_TEXT);
  });

  it("suggests state and ZIP, a neighbor's number, and an intersection, and drops 'very new'", () => {
    const text = renderMissText(NO_MATCH_EVERYWHERE);
    expect(text).toContain('state, and ZIP');
    expect(text).toContain("neighbor's house number");
    expect(text).toContain('intersection');
    expect(text.toLowerCase()).not.toContain('very new');
    // A same-side neighbor first (same census block), the intersection second, with its caution.
    expect(text.indexOf("neighbor's house number")).toBeLessThan(
      text.indexOf('nearest intersection'),
    );
    expect(text).toContain('a street can be a district boundary');
  });

  it('names only the lists it searched', () => {
    const [firstLine] = renderMissText({ kind: 'no-match', benchmarksTried: ['current'] }).split(
      '\n',
    );
    expect(firstLine).toBe(
      'The Census Geocoder found no match for that address in its current address list.',
    );
  });

  it('prints only its two fixed public examples', () => {
    expect(NO_MATCH_GUIDANCE_EXAMPLES).toEqual([
      NO_MATCH_EXAMPLE_ADDRESS,
      NO_MATCH_EXAMPLE_INTERSECTION,
    ]);
    for (const example of NO_MATCH_GUIDANCE_EXAMPLES) {
      expect(renderMissText(NO_MATCH_EVERYWHERE).split(example)).toHaveLength(2);
    }
  });

  it('renders benchmarksTried in --json', () => {
    expect(JSON.parse(renderMissJson({ kind: 'no-match', benchmarksTried: ['current'] }))).toEqual({
      outcome: 'no-match',
      benchmarksTried: ['current'],
    });
  });
});

describe('misses after a 2020 match say so in one line', () => {
  const PLACE_MISSES = [
    { kind: 'ambiguous', matchCount: 2 },
    { kind: 'outside-indiana', stateFips: '39' },
    { kind: 'layer-missing', seat: 'congressional', presentLayerKeys: [] },
    { kind: 'placeholder-district', seat: 'stateHouse', censusGeoid: '18ZZZ' },
  ] as const;

  it.each(PLACE_MISSES)('appends the note to $kind when the 2020 list placed it', (miss) => {
    const current = renderMissText({ ...miss, benchmark: 'current' });
    const fallback = renderMissText({ ...miss, benchmark: 'census2020' });
    expect(current).not.toContain('2020');
    expect(fallback).toBe(`${current}${FALLBACK_NOTE}`);
  });

  it.each(PLACE_MISSES)('carries the benchmark into --json for $kind', (miss) => {
    expect(JSON.parse(renderMissJson({ ...miss, benchmark: 'census2020' }))).toEqual({
      outcome: miss.kind,
      ...Object.fromEntries(Object.entries(miss).filter(([key]) => key !== 'kind')),
      benchmark: 'census2020',
    });
  });
});
