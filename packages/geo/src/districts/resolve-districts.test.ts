import { inspect } from 'node:util';
import type { Result } from '@just-us/shared';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  type GeocoderResponse,
  geocoderResponseSchema,
  locationsResponseSchema,
  type MatchedAddress,
  pointGeographiesResponseSchema,
} from '../census/geocoder-response-schema.js';
import { CensusGeographyContractError } from '../errors.js';
import {
  BROWN_COUNTY_COURTHOUSE_FIXTURE,
  NO_MATCH_FIXTURE,
  RESOLVED_GEOCODER_FIXTURES,
  STATEHOUSE_FALLBACK_PATH_FIXTURE,
  STATEHOUSE_FIXTURE,
  WEST_OHIO_STREET_FIXTURE,
} from '../testing/geocoder-fixture-addresses.js';
import {
  loadRecordedGeocoderBody,
  loadRecordedLocationsBody,
  loadRecordedPointGeographiesBody,
  PLACEHOLDER_FEATURES,
  type RawGeocoderBody,
  type RawPointGeographiesBody,
  withCongressionalOrdinal,
  withDuplicateCongressionalLayer,
  withEmptyLayer,
  withExtraLayer,
  withFeatureField,
  withFeatures,
  withLegislativeYear,
  withMatches,
  withoutFeatureField,
  withoutLayer,
  withPlaceholderFeature,
  withStateFips,
} from '../testing/geocoder-fixtures.js';
import { CENSUS_DISTRICT_SEATS } from './district-seats.js';
import {
  type DistrictResolution,
  PLACEHOLDER_GEOID_PATTERN,
  RESOLUTION_MISS_KINDS,
  type ResolutionMiss,
  resolveDistricts,
  resolveDistrictsAtPoint,
} from './resolve-districts.js';

const STATEHOUSE_CODES = {
  congressional: 'IN-CD-07',
  usSenate: 'IN-US-SEN',
  stateSenate: 'IN-SD-46',
  stateHouse: 'IN-HD-97',
} as const;
const STATEHOUSE_GEOIDS = { congressional: '1807', stateSenate: '18046', stateHouse: '18097' };
const STATEHOUSE_LAYER_KEYS = [
  '120th Congressional Districts',
  '2026 State Legislative Districts - Lower',
  '2026 State Legislative Districts - Upper',
];

let statehouse: RawGeocoderBody;
let westOhio: RawGeocoderBody;

beforeAll(async () => {
  statehouse = await loadRecordedGeocoderBody(STATEHOUSE_FIXTURE.input);
  westOhio = await loadRecordedGeocoderBody(WEST_OHIO_STREET_FIXTURE.input);
});

function resolveBody(body: RawGeocoderBody): Result<DistrictResolution, ResolutionMiss> {
  const response: GeocoderResponse = geocoderResponseSchema.parse(body);
  return resolveDistricts(response);
}

function resolvedOf(body: RawGeocoderBody): DistrictResolution {
  const result = resolveBody(body);
  if (!result.ok) {
    throw new Error(`expected a resolution, got ${JSON.stringify(result.error)}`);
  }
  return result.value;
}

function missOf(body: RawGeocoderBody): ResolutionMiss {
  const result = resolveBody(body);
  if (result.ok) {
    throw new Error('expected a miss, got a resolution');
  }
  return result.error;
}

function contractErrorOf(body: RawGeocoderBody): CensusGeographyContractError {
  try {
    resolveBody(body);
  } catch (error) {
    if (error instanceof CensusGeographyContractError) {
      return error;
    }
    throw error;
  }
  throw new Error('expected a CensusGeographyContractError');
}

function codesOf(resolution: DistrictResolution): Record<string, string> {
  const { censusGeoids: _censusGeoids, mapVintage: _mapVintage, ...codes } = resolution.districts;
  return codes;
}

describe('resolveDistricts over the recorded fixtures (AC 1)', () => {
  it.each(RESOLVED_GEOCODER_FIXTURES)('resolves $label as recorded', async (fixture) => {
    const resolution = resolvedOf(await loadRecordedGeocoderBody(fixture.input));
    expect(codesOf(resolution)).toEqual(fixture.expected.codes);
    expect(resolution.districts.usSenate).toBe('IN-US-SEN');
    expect(resolution.districts.censusGeoids).toEqual(fixture.expected.censusGeoids);
    expect(resolution.districts.mapVintage).toEqual({
      congressNumber: 120,
      stateSenateMapYear: 2026,
      stateHouseMapYear: 2026,
    });
    expect(resolution.matchedAddress.reveal()).toBe(fixture.expected.matchedAddress);
  });

  it('resolves the Statehouse and 101 W Ohio St to 7 / 46 / 97', () => {
    expect(codesOf(resolvedOf(statehouse))).toEqual(STATEHOUSE_CODES);
    expect(codesOf(resolvedOf(westOhio))).toEqual(STATEHOUSE_CODES);
  });

  it('resolves the Allen County Courthouse to 3 / 16 / 82 and the Brown County Courthouse to 9 / 44 / 62', async () => {
    const [allen, brown] = RESOLVED_GEOCODER_FIXTURES.slice(2);
    expect(allen?.expected.codes).toMatchObject({
      congressional: 'IN-CD-03',
      stateSenate: 'IN-SD-16',
      stateHouse: 'IN-HD-82',
    });
    expect(brown?.expected.codes).toMatchObject({
      congressional: 'IN-CD-09',
      stateSenate: 'IN-SD-44',
      stateHouse: 'IN-HD-62',
    });
    const brownResolution = resolvedOf(
      await loadRecordedGeocoderBody(BROWN_COUNTY_COURTHOUSE_FIXTURE.input),
    );
    expect(brownResolution.districts.stateHouse).toBe('IN-HD-62');
  });

  it('returns the recorded no-match as a typed miss (AC 3)', async () => {
    expect(missOf(await loadRecordedGeocoderBody(NO_MATCH_FIXTURE.input))).toEqual({
      kind: 'no-match',
      benchmarksTried: ['current'],
    });
  });
});

describe('the matched address (AC 3: returned for confirmation, never printed)', () => {
  it('is revealed only on purpose', () => {
    const resolution = resolvedOf(statehouse);
    expect(resolution.matchedAddress.reveal()).toBe('200 W WASHINGTON ST, INDIANAPOLIS, IN, 46204');
    for (const printed of [
      JSON.stringify(resolution),
      `${resolution.matchedAddress}`,
      inspect(resolution, { depth: null }),
    ]) {
      expect(printed).not.toContain('WASHINGTON');
    }
    expect(JSON.stringify(resolution)).toContain('[redacted matched-address]');
  });

  it('returns frozen data', () => {
    const resolution = resolvedOf(statehouse);
    expect(Object.isFrozen(resolution)).toBe(true);
    expect(Object.isFrozen(resolution.districts)).toBe(true);
    expect(Object.isFrozen(resolution.districts.censusGeoids)).toBe(true);
    expect(Object.isFrozen(resolution.districts.mapVintage)).toBe(true);
  });
});

describe('layer-name drift (AC 2)', () => {
  it.each([119, 121, 122, 123])(
    'accepts the %ith Congressional Districts layer when CDSESSN agrees',
    (congressNumber) => {
      const resolution = resolvedOf(
        withCongressionalOrdinal(statehouse, congressNumber, String(congressNumber)),
      );
      expect(codesOf(resolution)).toEqual(STATEHOUSE_CODES);
      expect(resolution.districts.mapVintage.congressNumber).toBe(congressNumber);
    },
  );

  it.each([
    ['Upper', 2024],
    ['Upper', 2028],
    ['Lower', 2024],
    ['Lower', 2028],
  ] as const)('accepts a %s legislative layer keyed %i', (chamber, year) => {
    const resolution = resolvedOf(withLegislativeYear(statehouse, chamber, year));
    expect(codesOf(resolution)).toEqual(STATEHOUSE_CODES);
    expect(
      chamber === 'Upper'
        ? resolution.districts.mapVintage.stateSenateMapYear
        : resolution.districts.mapVintage.stateHouseMapYear,
    ).toBe(year);
  });

  it('accepts a full republish: 121st Congress and 2028 maps at once', () => {
    const republished = withLegislativeYear(
      withLegislativeYear(withCongressionalOrdinal(statehouse, 121, '121'), 'Upper', 2028),
      'Lower',
      2028,
    );
    expect(resolvedOf(republished).districts).toMatchObject({
      ...STATEHOUSE_CODES,
      censusGeoids: STATEHOUSE_GEOIDS,
      mapVintage: { congressNumber: 121, stateSenateMapYear: 2028, stateHouseMapYear: 2028 },
    });
  });

  it('ignores extra layers and extra fields', () => {
    const noisy = withFeatureField(
      withFeatureField(
        withExtraLayer(statehouse, 'Unified School Districts', [{ GEOID: '1804770', NAME: 'IPS' }]),
        'congressional',
        'CD121',
        '07',
      ),
      'stateHouse',
      'NEWFIELD',
      'anything',
    );
    expect(codesOf(resolvedOf(noisy))).toEqual(STATEHOUSE_CODES);
  });

  it('does not depend on the order of the layer keys', () => {
    const [match] = statehouse.result.addressMatches;
    const reversed: RawGeocoderBody = {
      ...statehouse,
      result: {
        ...statehouse.result,
        addressMatches: [
          {
            matchedAddress: match?.matchedAddress ?? '',
            geographies: Object.fromEntries(Object.entries(match?.geographies ?? {}).reverse()),
          },
        ],
      },
    };
    expect(resolvedOf(reversed).districts).toEqual(resolvedOf(statehouse).districts);
    const missingTwo = withoutLayer(withoutLayer(reversed, 'stateHouse'), 'stateSenate');
    expect(missOf(missingTwo)).toMatchObject({ kind: 'layer-missing', seat: 'stateSenate' });
  });
});

describe('missing layers and placeholders (AC 2: typed DistrictResolutionError)', () => {
  it.each(CENSUS_DISTRICT_SEATS)('reports layer-missing when the %s layer is absent', (seat) => {
    const miss = missOf(withoutLayer(statehouse, seat));
    expect(miss.kind).toBe('layer-missing');
    if (miss.kind === 'layer-missing') {
      expect(miss.seat).toBe(seat);
      expect(miss.presentLayerKeys).toHaveLength(2);
      expect(miss.presentLayerKeys).toEqual([...miss.presentLayerKeys].sort());
      expect(STATEHOUSE_LAYER_KEYS).toEqual(expect.arrayContaining([...miss.presentLayerKeys]));
    }
  });

  it.each(CENSUS_DISTRICT_SEATS)('reports layer-missing when the %s layer is empty', (seat) => {
    expect(missOf(withEmptyLayer(statehouse, seat))).toEqual({
      kind: 'layer-missing',
      seat,
      presentLayerKeys: STATEHOUSE_LAYER_KEYS,
      benchmark: 'current',
    });
  });

  it('names the first missing seat in seat order', () => {
    const miss = missOf(withoutLayer(withoutLayer(statehouse, 'stateHouse'), 'congressional'));
    expect(miss).toEqual({
      kind: 'layer-missing',
      seat: 'congressional',
      presentLayerKeys: ['2026 State Legislative Districts - Upper'],
      benchmark: 'current',
    });
  });

  it('lists every key it did receive, including unrelated layers', () => {
    const miss = missOf(withExtraLayer(withoutLayer(statehouse, 'stateHouse'), 'Counties', []));
    expect(miss).toMatchObject({
      presentLayerKeys: [
        '120th Congressional Districts',
        '2026 State Legislative Districts - Upper',
        'Counties',
      ],
    });
  });

  it.each([
    ['congressional', '18ZZ'],
    ['stateSenate', '18ZZZ'],
    ['stateHouse', '18ZZZ'],
  ] as const)('reports placeholder-district for a %s placeholder (%s)', (seat, censusGeoid) => {
    expect(missOf(withPlaceholderFeature(statehouse, seat))).toEqual({
      kind: 'placeholder-district',
      seat,
      censusGeoid,
      benchmark: 'current',
    });
    expect(PLACEHOLDER_GEOID_PATTERN.test(PLACEHOLDER_FEATURES[seat].GEOID)).toBe(true);
  });

  it('names the first placeholder seat in seat order', () => {
    const both = withPlaceholderFeature(
      withPlaceholderFeature(statehouse, 'stateHouse'),
      'stateSenate',
    );
    expect(missOf(both)).toMatchObject({ kind: 'placeholder-district', seat: 'stateSenate' });
  });

  it('reports a missing layer before a placeholder, and a placeholder before any contract check', () => {
    const missingAndPlaceholder = withPlaceholderFeature(
      withoutLayer(statehouse, 'stateHouse'),
      'congressional',
    );
    expect(missOf(missingAndPlaceholder)).toMatchObject({
      kind: 'layer-missing',
      seat: 'stateHouse',
    });
    const placeholderAndMismatch = withPlaceholderFeature(
      withCongressionalOrdinal(statehouse, 121, '120'),
      'stateHouse',
    );
    expect(missOf(placeholderAndMismatch)).toMatchObject({
      kind: 'placeholder-district',
      seat: 'stateHouse',
    });
  });
});

describe('match count and state (AC 3)', () => {
  it('reports two matches as ambiguous, without the candidates', () => {
    const miss = missOf(withMatches(statehouse, westOhio));
    expect(miss).toEqual({ kind: 'ambiguous', matchCount: 2, benchmark: 'current' });
    const serialized = JSON.stringify(miss);
    for (const fragment of ['WASHINGTON', 'OHIO', '46204', 'INDIANAPOLIS', '1807']) {
      expect(serialized).not.toContain(fragment);
    }
  });

  it('reports the 50-match cap as ambiguous', () => {
    const fifty = withMatches(statehouse, ...Array.from({ length: 49 }, () => statehouse));
    expect(missOf(fifty)).toEqual({ kind: 'ambiguous', matchCount: 50, benchmark: 'current' });
  });

  it('checks the match count before anything else, even a broken layer contract', () => {
    const brokenPair = withMatches(withDuplicateCongressionalLayer(statehouse), westOhio);
    expect(missOf(brokenPair)).toEqual({ kind: 'ambiguous', matchCount: 2, benchmark: 'current' });
  });

  it('reports an Ohio match as outside-indiana', () => {
    expect(missOf(withStateFips(statehouse, '39'))).toEqual({
      kind: 'outside-indiana',
      stateFips: '39',
      benchmark: 'current',
    });
  });

  it('reports outside-indiana before a missing layer', () => {
    expect(missOf(withoutLayer(withStateFips(statehouse, '39'), 'stateHouse'))).toEqual({
      kind: 'outside-indiana',
      stateFips: '39',
      benchmark: 'current',
    });
  });

  it('reports outside-indiana when a single layer points at another state', () => {
    expect(missOf(withFeatureField(statehouse, 'stateHouse', 'GEOID', '17097'))).toEqual({
      kind: 'outside-indiana',
      stateFips: '17',
      benchmark: 'current',
    });
  });
});

describe('contract violations throw CensusGeographyContractError', () => {
  it('rejects a Congress number that disagrees with CDSESSN', () => {
    const error = contractErrorOf(withCongressionalOrdinal(statehouse, 121, '120'));
    expect(error).toMatchObject({
      violation: 'congress-session-mismatch',
      seat: 'congressional',
      detail: { layerKey: '121st Congressional Districts', cdsessn: '120' },
    });
    expect(error.message).toContain('layer "121st Congressional Districts" has CDSESSN "120"');
  });

  it('rejects a congressional layer without CDSESSN', () => {
    expect(contractErrorOf(withCongressionalOrdinal(statehouse, 120, null))).toMatchObject({
      violation: 'congress-session-mismatch',
      detail: { layerKey: '120th Congressional Districts' },
    });
  });

  it('rejects a CDSESSN that is not a number', () => {
    expect(
      contractErrorOf(withFeatureField(statehouse, 'congressional', 'CDSESSN', '12O')),
    ).toMatchObject({
      violation: 'congress-session-mismatch',
    });
  });

  it('rejects two features for one point', () => {
    expect(contractErrorOf(withFeatures(statehouse, 'stateSenate', 2))).toMatchObject({
      violation: 'multiple-features',
      seat: 'stateSenate',
      detail: { layerKey: '2026 State Legislative Districts - Upper', featureCount: 2 },
    });
  });

  it('rejects a numeric GEOID as malformed, naming only the path and code', () => {
    const error = contractErrorOf(withFeatureField(statehouse, 'congressional', 'GEOID', 1807));
    expect(error).toMatchObject({
      violation: 'malformed-feature',
      detail: { layerKey: '120th Congressional Districts', issues: ['GEOID: invalid_type'] },
    });
  });

  it('rejects a feature without BASENAME as malformed', () => {
    expect(
      contractErrorOf(withoutFeatureField(statehouse, 'stateHouse', 'BASENAME')),
    ).toMatchObject({
      violation: 'malformed-feature',
      seat: 'stateHouse',
    });
  });

  it('rejects a lower-case GEOID as malformed', () => {
    expect(
      contractErrorOf(withFeatureField(statehouse, 'stateHouse', 'GEOID', '18zzz')),
    ).toMatchObject({
      violation: 'malformed-feature',
      detail: { issues: ['GEOID: invalid_format'] },
    });
  });

  it('rejects a BASENAME that disagrees with the GEOID', () => {
    expect(
      contractErrorOf(withFeatureField(statehouse, 'congressional', 'BASENAME', '8')),
    ).toMatchObject({
      violation: 'inconsistent-feature',
      detail: { basename: '8', geoid: '1807', expectedNumber: 7 },
    });
  });

  it('rejects a STATE that disagrees with the GEOID prefix', () => {
    expect(
      contractErrorOf(withFeatureField(statehouse, 'congressional', 'STATE', '17')),
    ).toMatchObject({
      violation: 'inconsistent-feature',
      detail: { state: '17', geoid: '1807' },
    });
  });

  it('rejects an Indiana GEOID with no seeded district', () => {
    expect(
      contractErrorOf(
        withFeatureField(
          withFeatureField(statehouse, 'congressional', 'GEOID', '1810'),
          'congressional',
          'BASENAME',
          '10',
        ),
      ),
    ).toMatchObject({ violation: 'unknown-district', detail: { geoid: '1810' } });
    expect(
      contractErrorOf(withFeatureField(statehouse, 'stateSenate', 'GEOID', '18051')),
    ).toMatchObject({
      violation: 'unknown-district',
      seat: 'stateSenate',
    });
  });

  it('rejects two congressional layers', () => {
    expect(contractErrorOf(withDuplicateCongressionalLayer(statehouse))).toMatchObject({
      violation: 'duplicate-layer',
      detail: { layerKeys: ['119th Congressional Districts', '120th Congressional Districts'] },
    });
  });

  it('never puts the matched address into a contract error', () => {
    const error = contractErrorOf(withCongressionalOrdinal(statehouse, 121, '120'));
    const serialized = JSON.stringify({ message: error.message, context: error.context });
    for (const fragment of ['WASHINGTON', '46204', 'INDIANAPOLIS']) {
      expect(serialized).not.toContain(fragment);
    }
  });
});

describe('never a partial result (AC 2)', () => {
  it('returns all four codes or a miss with no value, for every non-throwing variant', () => {
    const variants: ReadonlyArray<RawGeocoderBody> = [
      statehouse,
      westOhio,
      withCongressionalOrdinal(statehouse, 119, '119'),
      withCongressionalOrdinal(statehouse, 121, '121'),
      withLegislativeYear(statehouse, 'Upper', 2028),
      withLegislativeYear(statehouse, 'Lower', 2024),
      ...CENSUS_DISTRICT_SEATS.flatMap((seat) => [
        withoutLayer(statehouse, seat),
        withEmptyLayer(statehouse, seat),
        withPlaceholderFeature(statehouse, seat),
      ]),
      withMatches(statehouse, westOhio),
      withStateFips(statehouse, '39'),
      withExtraLayer(statehouse, 'Unified School Districts', []),
      { ...statehouse, result: { ...statehouse.result, addressMatches: [] } },
    ];
    const kinds = new Set<string>();
    for (const variant of variants) {
      const result = resolveBody(variant);
      if (result.ok) {
        kinds.add('resolved');
        const { districts } = result.value;
        for (const code of [
          districts.congressional,
          districts.usSenate,
          districts.stateSenate,
          districts.stateHouse,
        ]) {
          expect(code).toMatch(/^IN-(CD|US|SD|HD)-/);
        }
        expect(Object.values(districts.censusGeoids)).toHaveLength(3);
      } else {
        kinds.add(result.error.kind);
        expect(result).not.toHaveProperty('value');
        expect(JSON.stringify(result.error)).not.toMatch(/IN-(CD|SD|HD)-/);
      }
    }
    expect([...kinds].toSorted()).toEqual(['resolved', ...RESOLUTION_MISS_KINDS].toSorted());
  });
});

describe('every outcome of resolveDistricts names the Current benchmark (M1-14 AC 2)', () => {
  it.each(RESOLVED_GEOCODER_FIXTURES)('resolves $label with benchmark current', async (fixture) => {
    expect(resolvedOf(await loadRecordedGeocoderBody(fixture.input)).benchmark).toBe('current');
  });

  it('tags every miss with current, and its own no-match with current only', async () => {
    const misses = [
      missOf(await loadRecordedGeocoderBody(NO_MATCH_FIXTURE.input)),
      missOf(withMatches(statehouse, westOhio)),
      missOf(withStateFips(statehouse, '39')),
      missOf(withoutLayer(statehouse, 'stateHouse')),
      missOf(withPlaceholderFeature(statehouse, 'stateSenate')),
    ];
    expect(misses.map((miss) => miss.kind)).toEqual([...RESOLUTION_MISS_KINDS]);
    const [noMatch, ...placeMisses] = misses;
    expect(noMatch).toEqual({ kind: 'no-match', benchmarksTried: ['current'] });
    for (const miss of placeMisses) {
      expect(miss).toMatchObject({ benchmark: 'current' });
    }
  });

  it('puts benchmark beside the codes and the matched address, nothing else', () => {
    expect(Object.keys(resolvedOf(statehouse))).toEqual([
      'districts',
      'matchedAddress',
      'benchmark',
    ]);
  });
});

describe('resolveDistrictsAtPoint (the Current districts at the 2020 point)', () => {
  let atStatehousePoint: RawPointGeographiesBody;
  let matchedIn2020: MatchedAddress;

  beforeAll(async () => {
    atStatehousePoint = await loadRecordedPointGeographiesBody(
      STATEHOUSE_FALLBACK_PATH_FIXTURE.input,
      'census2020',
    );
    const located = locationsResponseSchema.parse(
      await loadRecordedLocationsBody(STATEHOUSE_FALLBACK_PATH_FIXTURE.input, 'census2020'),
    );
    const [location] = located.addressMatches;
    if (location === undefined) {
      throw new Error('the recorded Statehouse location has no match');
    }
    matchedIn2020 = location.matchedAddress;
  });

  function resolveAtPoint(
    body: RawPointGeographiesBody,
  ): Result<DistrictResolution, ResolutionMiss> {
    return resolveDistrictsAtPoint(pointGeographiesResponseSchema.parse(body), {
      matchedAddress: matchedIn2020,
      benchmark: 'census2020',
    });
  }

  function missAtPoint(body: RawPointGeographiesBody): ResolutionMiss {
    const result = resolveAtPoint(body);
    if (result.ok) {
      throw new Error('expected a miss, got a resolution');
    }
    return result.error;
  }

  it('resolves the recorded Statehouse point to 7 / 46 / 97 from the Current maps, tagged census2020', () => {
    const result = resolveAtPoint(atStatehousePoint);
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    const resolution = result.value;
    expect(codesOf(resolution)).toEqual(STATEHOUSE_FALLBACK_PATH_FIXTURE.expected.codes);
    expect(resolution.districts.censusGeoids).toEqual(
      STATEHOUSE_FALLBACK_PATH_FIXTURE.expected.censusGeoids,
    );
    expect(resolution.districts.mapVintage).toEqual({
      congressNumber: 120,
      stateSenateMapYear: 2026,
      stateHouseMapYear: 2026,
    });
    expect(resolution.benchmark).toBe('census2020');
    expect(resolution.matchedAddress.reveal()).toBe(
      STATEHOUSE_FALLBACK_PATH_FIXTURE.expected.matchedAddress,
    );
  });

  it('holds nothing but codes, the matched address and the benchmark: no slot for the point (AC 3)', () => {
    const result = resolveAtPoint(atStatehousePoint);
    if (!result.ok) {
      throw new Error('expected a resolution');
    }
    expect(Object.keys(result.value)).toEqual(['districts', 'matchedAddress', 'benchmark']);
    expect(Object.isFrozen(result.value)).toBe(true);
    const printed = [JSON.stringify(result.value), inspect(result.value, { depth: null })];
    for (const text of printed) {
      for (const fragment of ['161791915136', '767217599485', '86.1617', '39.7672', 'WASHINGTON']) {
        expect(text).not.toContain(fragment);
      }
    }
  });

  it('tags the outcome with whichever benchmark the caller names', () => {
    const result = resolveDistrictsAtPoint(
      pointGeographiesResponseSchema.parse(atStatehousePoint),
      {
        matchedAddress: matchedIn2020,
        benchmark: 'current',
      },
    );
    expect(result.ok && result.value.benchmark).toBe('current');
  });

  it('reports a point in another state as outside-indiana, tagged census2020', () => {
    expect(missAtPoint(withStateFips(atStatehousePoint, '39'))).toEqual({
      kind: 'outside-indiana',
      stateFips: '39',
      benchmark: 'census2020',
    });
  });

  it.each([
    ['congressional', '18ZZ'],
    ['stateSenate', '18ZZZ'],
    ['stateHouse', '18ZZZ'],
  ] as const)(
    'reports a %s placeholder (%s) at the point, tagged census2020',
    (seat, censusGeoid) => {
      expect(missAtPoint(withPlaceholderFeature(atStatehousePoint, seat))).toEqual({
        kind: 'placeholder-district',
        seat,
        censusGeoid,
        benchmark: 'census2020',
      });
    },
  );

  it('reports a point with no district layer at all as layer-missing with no keys', () => {
    const noLayers = withoutLayer(
      withoutLayer(withoutLayer(atStatehousePoint, 'congressional'), 'stateSenate'),
      'stateHouse',
    );
    expect(noLayers.result.geographies).toEqual({});
    expect(missAtPoint(noLayers)).toEqual({
      kind: 'layer-missing',
      seat: 'congressional',
      presentLayerKeys: [],
      benchmark: 'census2020',
    });
  });

  it.each(CENSUS_DISTRICT_SEATS)(
    'reports an empty %s layer at the point as layer-missing',
    (seat) => {
      expect(missAtPoint(withEmptyLayer(atStatehousePoint, seat))).toMatchObject({
        kind: 'layer-missing',
        seat,
        benchmark: 'census2020',
      });
    },
  );

  it('throws the same contract violations as the Current path, without the point', () => {
    let caught: unknown;
    try {
      resolveAtPoint(withFeatures(atStatehousePoint, 'stateHouse', 2));
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(CensusGeographyContractError);
    expect(caught).toMatchObject({ violation: 'multiple-features', seat: 'stateHouse' });
    const serialized =
      caught instanceof CensusGeographyContractError
        ? JSON.stringify({ message: caught.message, context: caught.context })
        : '';
    for (const fragment of ['161791915136', '767217599485', '86.16', '39.76']) {
      expect(serialized).not.toContain(fragment);
    }
  });

  it('never returns a partial result over any derived point body', () => {
    const variants: ReadonlyArray<RawPointGeographiesBody> = [
      atStatehousePoint,
      withStateFips(atStatehousePoint, '39'),
      ...CENSUS_DISTRICT_SEATS.flatMap((seat) => [
        withoutLayer(atStatehousePoint, seat),
        withEmptyLayer(atStatehousePoint, seat),
        withPlaceholderFeature(atStatehousePoint, seat),
      ]),
    ];
    for (const variant of variants) {
      const result = resolveAtPoint(variant);
      if (result.ok) {
        expect(Object.values(result.value.districts.censusGeoids)).toHaveLength(3);
      } else {
        expect(result).not.toHaveProperty('value');
        expect(JSON.stringify(result.error)).not.toMatch(/IN-(CD|SD|HD)-/);
      }
    }
  });
});
