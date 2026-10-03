/**
 * Acceptance tests for the M1-14 benchmark cascade as a lookup runs it (`resolveDistrictsForAddress`),
 * derived from the card's acceptance criteria and the design's public interfaces, not from the
 * implementer's own tests. Every case goes through the real `createHttpClient` over a routed fake
 * fetch that classifies requests by URL path alone and remembers what it was asked, so the order,
 * the count and the exact URLs of the requests are asserted independently of the code that builds
 * them. Bodies are the real recordings (Statehouse, invented no-match) or pure transforms of them.
 *
 * Covers: AC1 (order, `locations/` for the 2020 list, Current maps only), AC2 (benchmark tags),
 * AC3 (what never reaches an error), AC4 (the four scenarios plus the branches), AC5 (request
 * budget, rate-limit bucket), and the adversarial list (hostile bodies, failures that must never
 * read as a no-match, Ctrl-C, retries, re-runs and concurrency).
 */
import {
  type Clock,
  createHttpClient,
  DEFAULT_HOST_POLICIES,
  HttpAbortedError,
  type HttpClient,
  HttpMissError,
  HttpRetryExhaustedError,
  HttpSchemaMismatchError,
  HttpStatusError,
  hasErrorCode,
  instantClock,
  KNOWN_HOSTS,
  type Result,
  replayFetch,
  SHARED_ERROR_CODES,
  unwrapOrThrow,
} from '@just-us/shared';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { GeocodeOptions } from '../census/geocoder-client.js';
import {
  CENSUS_BENCHMARK_NAMES,
  CENSUS_DISTRICT_LAYERS,
  CENSUS_DISTRICT_VINTAGE,
  type GeocoderBenchmark,
} from '../census/geocoder-constants.js';
import type { CensusDistrictSeat } from '../districts/district-seats.js';
import type { DistrictResolution, ResolutionMiss } from '../districts/resolve-districts.js';
import {
  type CensusContractViolation,
  CensusGeographyContractError,
  GEO_ERROR_CODES,
} from '../errors.js';
import {
  addressInputOf,
  CASCADE_REQUEST_KINDS,
  type CascadeRecordings,
  type CascadeRequestKind,
  type CascadeRoutes,
  CENSUS_ORIGIN,
  describeThrown,
  findLeaks,
  inOrder,
  LOCATION_REQUEST_FRAGMENTS,
  loadCascadeRecordings,
  pointLeakFragments,
  type RoutedFetch,
  rejectionOf,
  respondFromUrl,
  respondRaw,
  respondRedirect,
  routedFetch,
  STATEHOUSE_ADDRESS_FRAGMENTS,
  statehouseGapRoutes,
} from '../testing/cascade-acceptance-support.js';
import {
  failWithNetworkError,
  hangUntilAborted,
  respondJson,
  respondText,
} from '../testing/fake-fetch.js';
import {
  ALLEN_COUNTY_COURTHOUSE_FIXTURE,
  NO_MATCH_FIXTURE,
  RESOLVED_GEOCODER_FIXTURES,
  STATEHOUSE_FIXTURE,
  WEST_OHIO_STREET_FIXTURE,
} from '../testing/geocoder-fixture-addresses.js';
import {
  GEOCODER_FIXTURE_DIRECTORY,
  loadRecordedGeocoderBody,
  type RawGeocoderBody,
  type RawLocationsBody,
  type RawPointGeographiesBody,
  withEmptyLayer,
  withFeatureField,
  withFeatures,
  withLocationMatchCount,
  withMatches,
  withoutLayer,
  withPlaceholderFeature,
  withStateFips,
} from '../testing/geocoder-fixtures.js';
import { resolveDistrictsForAddress } from './resolve-districts-for-address.js';

const FIXED_NOW = Date.parse('2026-10-03T15:00:00Z');
const CENSUS_POLICY = DEFAULT_HOST_POLICIES[KNOWN_HOSTS.censusGeocoder];

const CURRENT = 'current-geographies' as const;
const LOCATIONS = 'fallback-locations' as const;
const POINT = 'point-geographies' as const;

const STATEHOUSE_MATCHED_ADDRESS = STATEHOUSE_FIXTURE.expected.matchedAddress;
const STATEHOUSE_ADDRESS_PARAMETER = '200+W+Washington+St%2C+Indianapolis%2C+IN+46204';

let recordings: CascadeRecordings;

beforeAll(async () => {
  recordings = await loadCascadeRecordings();
});

afterEach(() => {
  vi.useRealTimers();
});

type CascadeOutcome = Result<DistrictResolution, ResolutionMiss>;

interface Cascade {
  readonly routed: RoutedFetch;
  readonly run: (input?: string, options?: GeocodeOptions) => Promise<CascadeOutcome>;
}

/** The cascade over a routed fake fetch, on the real HTTP client with a clock that never waits. */
function cascadeOver(routes: CascadeRoutes, clock: Clock = instantClock(FIXED_NOW)): Cascade {
  const routed = routedFetch(routes);
  const http: HttpClient = createHttpClient({ fetch: routed.fetch, clock });
  return {
    routed,
    run: (input = STATEHOUSE_FIXTURE.input, options = {}) =>
      resolveDistrictsForAddress(http, addressInputOf(input), options),
  };
}

function resolutionOf(outcome: CascadeOutcome): DistrictResolution {
  return unwrapOrThrow(
    outcome,
    (miss) => new Error(`expected a resolution, got a ${miss.kind} miss`),
  );
}

function missOf(outcome: CascadeOutcome): ResolutionMiss {
  if (outcome.ok) {
    throw new Error('expected a miss, got a resolution');
  }
  return outcome.error;
}

/** District codes of a resolution as a plain object, for readable comparisons. */
function codesOf(resolution: DistrictResolution): Readonly<Record<string, string>> {
  const { congressional, usSenate, stateSenate, stateHouse } = resolution.districts;
  return { congressional, usSenate, stateSenate, stateHouse };
}

const STATEHOUSE_CODES = {
  congressional: 'IN-CD-07',
  usSenate: 'IN-US-SEN',
  stateSenate: 'IN-SD-46',
  stateHouse: 'IN-HD-97',
} as const;

/** The only layer names a district may be read from: Current's, never a 2018 or 116th-Congress one. */
function expectDistrictsOnlyFromCurrentVintage(hrefs: ReadonlyArray<string>): void {
  const knownBenchmarks: ReadonlyArray<string> = Object.values(CENSUS_BENCHMARK_NAMES);
  for (const href of hrefs) {
    const url = new URL(href);
    expect(url.origin).toBe(CENSUS_ORIGIN);
    expect(knownBenchmarks).toContain(url.searchParams.get('benchmark'));
    if (url.pathname.includes('/geographies/')) {
      expect(url.searchParams.get('benchmark')).toBe('Public_AR_Current');
      expect(url.searchParams.get('vintage')).toBe('Current_Current');
      expect(url.searchParams.get('layers')).toBe('54,56,58');
    } else {
      expect(url.pathname).toBe('/geocoder/locations/onelineaddress');
      expect(url.searchParams.get('benchmark')).toBe('Public_AR_Census2020');
      expect(url.searchParams.has('vintage')).toBe(false);
      expect(url.searchParams.has('layers')).toBe(false);
    }
  }
}

describe('AC1: the cascade asks Census for exactly three things, in order, and reads districts only from Current', () => {
  it('asks Current, then the 2020 list for the address alone, then Current districts at that point', async () => {
    const cascade = cascadeOver(statehouseGapRoutes(recordings));
    const resolution = resolutionOf(await cascade.run());
    const { x, y } = recordings.statehousePoint;
    expect(cascade.routed.hrefs()).toEqual([
      `${CENSUS_ORIGIN}/geocoder/geographies/onelineaddress?address=${STATEHOUSE_ADDRESS_PARAMETER}&benchmark=Public_AR_Current&vintage=Current_Current&layers=54%2C56%2C58&format=json`,
      `${CENSUS_ORIGIN}/geocoder/locations/onelineaddress?address=${STATEHOUSE_ADDRESS_PARAMETER}&benchmark=Public_AR_Census2020&format=json`,
      `${CENSUS_ORIGIN}/geocoder/geographies/coordinates?x=${x}&y=${y}&benchmark=Public_AR_Current&vintage=Current_Current&layers=54%2C56%2C58&format=json`,
    ]);
    expect(cascade.routed.kinds()).toEqual([CURRENT, LOCATIONS, POINT]);
    expect(codesOf(resolution)).toEqual(STATEHOUSE_CODES);
    expect(resolution.benchmark).toBe('census2020');
    expect(resolution.matchedAddress.reveal()).toBe(STATEHOUSE_MATCHED_ADDRESS);
  });

  it('the 2020 request goes to locations/ and never to geographies/; the point request is the only other geographies call', async () => {
    const cascade = cascadeOver(statehouseGapRoutes(recordings));
    await cascade.run();
    const [first, second, third] = cascade.routed.requests();
    expect(new URL(first?.href ?? '').pathname).toBe('/geocoder/geographies/onelineaddress');
    expect(new URL(second?.href ?? '').pathname).toBe('/geocoder/locations/onelineaddress');
    expect(new URL(third?.href ?? '').pathname).toBe('/geocoder/geographies/coordinates');
    const census2020Requests = cascade.routed
      .requests()
      .filter(({ href }) => new URL(href).searchParams.get('benchmark') === 'Public_AR_Census2020');
    expect(census2020Requests.map(({ kind }) => kind)).toEqual([LOCATIONS]);
  });

  it('serves R2 and R3 from the recordings by exact URL, so the URL builders match what the Census was asked', async () => {
    const replay = replayFetch({ directory: GEOCODER_FIXTURE_DIRECTORY });
    const cascade = cascadeOver({
      currentGeographies: respondJson(recordings.currentNoMatch),
      fallbackLocations: replay,
      pointGeographies: replay,
    });
    // replayFetch throws HttpFixtureMissingError for any URL that was not recorded.
    const resolution = resolutionOf(await cascade.run());
    expect(resolution.benchmark).toBe('census2020');
    expect(codesOf(resolution)).toEqual(STATEHOUSE_CODES);
  });

  it('asks the 2020 list for the address and benchmark only: no vintage, no layers, no point', async () => {
    const cascade = cascadeOver(statehouseGapRoutes(recordings));
    await cascade.run();
    const locationsUrl = new URL(cascade.routed.hrefs()[1] ?? '');
    expect([...locationsUrl.searchParams.keys()]).toEqual(['address', 'benchmark', 'format']);
    expect(locationsUrl.searchParams.get('address')).toBe(STATEHOUSE_FIXTURE.input);
    expect(locationsUrl.searchParams.get('format')).toBe('json');
  });

  it('sends the point as x then y, then the fixed Current query, and nothing else', async () => {
    const cascade = cascadeOver(statehouseGapRoutes(recordings));
    await cascade.run();
    const pointUrl = new URL(cascade.routed.hrefs()[2] ?? '');
    expect([...pointUrl.searchParams.keys()]).toEqual([
      'x',
      'y',
      'benchmark',
      'vintage',
      'layers',
      'format',
    ]);
    expect(pointUrl.searchParams.get('x')).toBe(String(recordings.statehousePoint.x));
    expect(pointUrl.searchParams.get('y')).toBe(String(recordings.statehousePoint.y));
    expect(pointUrl.searchParams.get('benchmark')).toBe(CENSUS_BENCHMARK_NAMES.current);
    expect(pointUrl.searchParams.get('vintage')).toBe(CENSUS_DISTRICT_VINTAGE);
    expect(pointUrl.searchParams.get('layers')).toBe(CENSUS_DISTRICT_LAYERS);
  });

  it('sends the resident the same address text on R1 and R2, and no request ever leaves the Census host', async () => {
    const cascade = cascadeOver(statehouseGapRoutes(recordings));
    await cascade.run();
    const [first, second] = cascade.routed.hrefs().map((href) => new URL(href));
    expect(first?.searchParams.get('address')).toBe(second?.searchParams.get('address'));
    for (const href of cascade.routed.hrefs()) {
      expect(href.startsWith(`${CENSUS_ORIGIN}/geocoder/`)).toBe(true);
    }
  });

  it('ignores any geographies the 2020 list sends with its address match: districts come from the point request only', async () => {
    const [currentMatch] = recordings.statehouseCurrent.result.addressMatches;
    const [locationMatch] = recordings.statehouseLocations.result.addressMatches;
    if (currentMatch === undefined || locationMatch === undefined) {
      throw new Error('recordings lost their first match');
    }
    // What the 2020 benchmark's own vintage would say (116th Congress, 2018 maps): other Indiana
    // districts, so a resolver that used them would visibly differ from 7 / 46 / 97.
    const preRedistricting = Object.fromEntries(
      Object.entries(currentMatch.geographies).map(([layer, features]) => {
        const isCongressional = layer.includes('Congressional');
        const isUpper = layer.includes('Upper');
        const stale = isCongressional
          ? { GEOID: '1802', BASENAME: '2', CDSESSN: '116', CD120: '02' }
          : isUpper
            ? { GEOID: '18036', BASENAME: '36', LSY: '2018' }
            : { GEOID: '18099', BASENAME: '99', LSY: '2018' };
        const staleLayer = isCongressional
          ? '116th Congressional Districts'
          : `2018 State Legislative Districts - ${isUpper ? 'Upper' : 'Lower'}`;
        return [staleLayer, features.map((feature) => ({ ...feature, ...stale }))];
      }),
    );
    const poisoned: RawLocationsBody = {
      ...recordings.statehouseLocations,
      result: {
        ...recordings.statehouseLocations.result,
        addressMatches: [{ ...locationMatch, geographies: preRedistricting }],
      },
    };
    const cascade = cascadeOver(
      statehouseGapRoutes(recordings, { fallbackLocations: respondJson(poisoned) }),
    );
    const resolution = resolutionOf(await cascade.run());
    expect(codesOf(resolution)).toEqual(STATEHOUSE_CODES);
    expect(resolution.districts.censusGeoids).toEqual(STATEHOUSE_FIXTURE.expected.censusGeoids);
    expect(resolution.districts.mapVintage).toEqual({
      congressNumber: 120,
      stateSenateMapYear: 2026,
      stateHouseMapYear: 2026,
    });
    expect(cascade.routed.kinds()).toEqual([CURRENT, LOCATIONS, POINT]);
  });

  it('every request is a body-less GET for JSON with no key, no cookie and no redirect following', async () => {
    const cascade = cascadeOver(statehouseGapRoutes(recordings));
    await cascade.run();
    const requests = cascade.routed.requests();
    expect(requests).toHaveLength(3);
    for (const { init } of requests) {
      expect(init.method).toBe('GET');
      expect(init.redirect).toBe('manual');
      expect(init.body ?? null).toBeNull();
      expect(Object.fromEntries(new Headers(init.headers))).toEqual({ accept: 'application/json' });
    }
  });

  it('a Current hit never reads anything from the 2020 list, for every recorded building', async () => {
    for (const fixture of RESOLVED_GEOCODER_FIXTURES) {
      const cascade = cascadeOver({
        currentGeographies: respondJson(await loadRecordedGeocoderBody(fixture.input)),
      });
      const resolution = resolutionOf(await cascade.run(fixture.input));
      expect(cascade.routed.kinds()).toEqual([CURRENT]);
      expect(resolution.benchmark).toBe('current');
      expect(codesOf(resolution)).toEqual(fixture.expected.codes);
    }
  });

  it('serves every Current hit from the recorded Current URL (the Current request is unchanged)', async () => {
    const replay = replayFetch({ directory: GEOCODER_FIXTURE_DIRECTORY });
    for (const fixture of RESOLVED_GEOCODER_FIXTURES) {
      const cascade = cascadeOver({ currentGeographies: replay });
      const resolution = resolutionOf(await cascade.run(fixture.input));
      expect(resolution.benchmark).toBe('current');
      expect(cascade.routed.callCount()).toBe(1);
    }
  });
});

/** One lookup scenario: what Census says, which requests that costs, and what the cascade reports. */
interface CascadeScenario {
  readonly name: string;
  readonly routes: (recorded: CascadeRecordings) => CascadeRoutes;
  readonly kinds: ReadonlyArray<CascadeRequestKind>;
  readonly expected:
    | { readonly outcome: 'resolved'; readonly benchmark: GeocoderBenchmark }
    | { readonly outcome: 'miss'; readonly miss: (recorded: CascadeRecordings) => ResolutionMiss }
    | {
        readonly outcome: 'throws';
        readonly violation: CensusContractViolation;
        readonly seat: CensusDistrictSeat;
      };
}

const SEATS_WITH_PLACEHOLDER_GEOIDS = [
  ['congressional', '18ZZ'],
  ['stateSenate', '18ZZZ'],
  ['stateHouse', '18ZZZ'],
] as const satisfies ReadonlyArray<readonly [CensusDistrictSeat, string]>;

const CENSUS_SEATS = ['congressional', 'stateSenate', 'stateHouse'] as const;

function currentOnly(
  derive: (recorded: CascadeRecordings) => RawGeocoderBody,
): CascadeScenario['routes'] {
  return (recorded) => ({ currentGeographies: respondJson(derive(recorded)) });
}

function currentGapWith(
  derive: (recorded: CascadeRecordings) => RawPointGeographiesBody,
): CascadeScenario['routes'] {
  return (recorded) =>
    statehouseGapRoutes(recorded, { pointGeographies: respondJson(derive(recorded)) });
}

function currentLayerKeysOf(body: RawGeocoderBody): ReadonlyArray<string> {
  return Object.keys(body.result.addressMatches[0]?.geographies ?? {}).toSorted();
}

function pointLayerKeysOf(body: RawPointGeographiesBody): ReadonlyArray<string> {
  return Object.keys(body.result.geographies).toSorted();
}

function withNoDistrictLayers(body: RawPointGeographiesBody): RawPointGeographiesBody {
  return { ...body, result: { ...body.result, geographies: {} } };
}

const SCENARIOS: ReadonlyArray<CascadeScenario> = [
  {
    name: 'Current matches the Statehouse',
    routes: currentOnly((recorded) => recorded.statehouseCurrent),
    kinds: [CURRENT],
    expected: { outcome: 'resolved', benchmark: 'current' },
  },
  {
    name: 'Current is ambiguous (two real recorded matches)',
    routes: currentOnly((recorded) =>
      withMatches(recorded.statehouseCurrent, recorded.westOhioCurrent),
    ),
    kinds: [CURRENT],
    expected: {
      outcome: 'miss',
      miss: () => ({ kind: 'ambiguous', matchCount: 2, benchmark: 'current' }),
    },
  },
  {
    name: 'Current places the match outside Indiana',
    routes: currentOnly((recorded) => withStateFips(recorded.statehouseCurrent, '39')),
    kinds: [CURRENT],
    expected: {
      outcome: 'miss',
      miss: () => ({ kind: 'outside-indiana', stateFips: '39', benchmark: 'current' }),
    },
  },
  ...SEATS_WITH_PLACEHOLDER_GEOIDS.map(
    ([seat, censusGeoid]): CascadeScenario => ({
      name: `Current has a placeholder ${seat} district`,
      routes: currentOnly((recorded) => withPlaceholderFeature(recorded.statehouseCurrent, seat)),
      kinds: [CURRENT],
      expected: {
        outcome: 'miss',
        miss: () => ({ kind: 'placeholder-district', seat, censusGeoid, benchmark: 'current' }),
      },
    }),
  ),
  ...CENSUS_SEATS.flatMap((seat): ReadonlyArray<CascadeScenario> => {
    const layerMissing =
      (derive: (recorded: CascadeRecordings) => RawGeocoderBody) =>
      (recorded: CascadeRecordings): ResolutionMiss => ({
        kind: 'layer-missing',
        seat,
        presentLayerKeys: currentLayerKeysOf(derive(recorded)),
        benchmark: 'current',
      });
    const withoutSeatLayer = (recorded: CascadeRecordings): RawGeocoderBody =>
      withoutLayer(recorded.statehouseCurrent, seat);
    const withEmptySeatLayer = (recorded: CascadeRecordings): RawGeocoderBody =>
      withEmptyLayer(recorded.statehouseCurrent, seat);
    return [
      {
        name: `Current has no ${seat} layer`,
        routes: currentOnly(withoutSeatLayer),
        kinds: [CURRENT],
        expected: { outcome: 'miss', miss: layerMissing(withoutSeatLayer) },
      },
      {
        name: `Current has an empty ${seat} layer`,
        routes: currentOnly(withEmptySeatLayer),
        kinds: [CURRENT],
        expected: { outcome: 'miss', miss: layerMissing(withEmptySeatLayer) },
      },
    ];
  }),
  {
    name: 'Current contradicts itself (two house features for one point)',
    routes: currentOnly((recorded) => withFeatures(recorded.statehouseCurrent, 'stateHouse', 2)),
    kinds: [CURRENT],
    expected: { outcome: 'throws', violation: 'multiple-features', seat: 'stateHouse' },
  },
  {
    name: 'a miss on every benchmark',
    routes: (recorded) =>
      statehouseGapRoutes(recorded, { fallbackLocations: respondJson(recorded.fallbackNoMatch) }),
    kinds: [CURRENT, LOCATIONS],
    expected: {
      outcome: 'miss',
      miss: () => ({ kind: 'no-match', benchmarksTried: ['current', 'census2020'] }),
    },
  },
  ...[2, 3, 50, 51].map(
    (matchCount): CascadeScenario => ({
      name: `the 2020 list matches ${matchCount} places`,
      routes: (recorded) =>
        statehouseGapRoutes(recorded, {
          fallbackLocations: respondJson(
            withLocationMatchCount(recorded.statehouseLocations, matchCount),
          ),
        }),
      kinds: [CURRENT, LOCATIONS],
      expected: {
        outcome: 'miss',
        miss: () => ({ kind: 'ambiguous', matchCount, benchmark: 'census2020' }),
      },
    }),
  ),
  {
    name: 'the 2020 list matches and its point resolves',
    routes: (recorded) => statehouseGapRoutes(recorded),
    kinds: [CURRENT, LOCATIONS, POINT],
    expected: { outcome: 'resolved', benchmark: 'census2020' },
  },
  {
    name: 'the 2020 point lies in another state',
    routes: currentGapWith((recorded) => withStateFips(recorded.statehousePointGeographies, '39')),
    kinds: [CURRENT, LOCATIONS, POINT],
    expected: {
      outcome: 'miss',
      miss: () => ({ kind: 'outside-indiana', stateFips: '39', benchmark: 'census2020' }),
    },
  },
  {
    name: 'the 2020 point lies on water outside Indiana (Illinois placeholders)',
    routes: currentGapWith((recorded) =>
      withStateFips(
        CENSUS_SEATS.reduce(
          (body, seat) => withPlaceholderFeature(body, seat),
          recorded.statehousePointGeographies,
        ),
        '17',
      ),
    ),
    kinds: [CURRENT, LOCATIONS, POINT],
    expected: {
      outcome: 'miss',
      miss: () => ({ kind: 'outside-indiana', stateFips: '17', benchmark: 'census2020' }),
    },
  },
  {
    name: 'the 2020 point straddles states (the first foreign district in seat order is reported)',
    routes: currentGapWith((recorded) =>
      withFeatureField(
        withFeatureField(recorded.statehousePointGeographies, 'stateSenate', 'GEOID', '39046'),
        'stateHouse',
        'GEOID',
        '26097',
      ),
    ),
    kinds: [CURRENT, LOCATIONS, POINT],
    expected: {
      outcome: 'miss',
      miss: () => ({ kind: 'outside-indiana', stateFips: '39', benchmark: 'census2020' }),
    },
  },
  ...SEATS_WITH_PLACEHOLDER_GEOIDS.map(
    ([seat, censusGeoid]): CascadeScenario => ({
      name: `the 2020 point has a placeholder ${seat} district in the Current vintage`,
      routes: currentGapWith((recorded) =>
        withPlaceholderFeature(recorded.statehousePointGeographies, seat),
      ),
      kinds: [CURRENT, LOCATIONS, POINT],
      expected: {
        outcome: 'miss',
        miss: () => ({ kind: 'placeholder-district', seat, censusGeoid, benchmark: 'census2020' }),
      },
    }),
  ),
  {
    name: 'the 2020 point has placeholders in every layer (the first seat in order is reported)',
    routes: currentGapWith((recorded) =>
      CENSUS_SEATS.reduce(
        (body, seat) => withPlaceholderFeature(body, seat),
        recorded.statehousePointGeographies,
      ),
    ),
    kinds: [CURRENT, LOCATIONS, POINT],
    expected: {
      outcome: 'miss',
      miss: () => ({
        kind: 'placeholder-district',
        seat: 'congressional',
        censusGeoid: '18ZZ',
        benchmark: 'census2020',
      }),
    },
  },
  {
    name: 'a missing layer outranks a placeholder at the 2020 point',
    routes: currentGapWith((recorded) =>
      withPlaceholderFeature(
        withoutLayer(recorded.statehousePointGeographies, 'stateHouse'),
        'stateSenate',
      ),
    ),
    kinds: [CURRENT, LOCATIONS, POINT],
    expected: {
      outcome: 'miss',
      miss: (recorded) => ({
        kind: 'layer-missing',
        seat: 'stateHouse',
        presentLayerKeys: pointLayerKeysOf(
          withoutLayer(recorded.statehousePointGeographies, 'stateHouse'),
        ),
        benchmark: 'census2020',
      }),
    },
  },
  {
    name: 'the 2020 point has no district layer at all',
    routes: currentGapWith((recorded) => withNoDistrictLayers(recorded.statehousePointGeographies)),
    kinds: [CURRENT, LOCATIONS, POINT],
    expected: {
      outcome: 'miss',
      miss: () => ({
        kind: 'layer-missing',
        seat: 'congressional',
        presentLayerKeys: [],
        benchmark: 'census2020',
      }),
    },
  },
  ...CENSUS_SEATS.flatMap((seat): ReadonlyArray<CascadeScenario> => {
    const withoutSeatLayer = (recorded: CascadeRecordings): RawPointGeographiesBody =>
      withoutLayer(recorded.statehousePointGeographies, seat);
    const withEmptySeatLayer = (recorded: CascadeRecordings): RawPointGeographiesBody =>
      withEmptyLayer(recorded.statehousePointGeographies, seat);
    const layerMissing =
      (derive: (recorded: CascadeRecordings) => RawPointGeographiesBody) =>
      (recorded: CascadeRecordings): ResolutionMiss => ({
        kind: 'layer-missing',
        seat,
        presentLayerKeys: pointLayerKeysOf(derive(recorded)),
        benchmark: 'census2020',
      });
    return [
      {
        name: `the 2020 point has no ${seat} layer`,
        routes: currentGapWith(withoutSeatLayer),
        kinds: [CURRENT, LOCATIONS, POINT],
        expected: { outcome: 'miss', miss: layerMissing(withoutSeatLayer) },
      },
      {
        name: `the 2020 point has an empty ${seat} layer`,
        routes: currentGapWith(withEmptySeatLayer),
        kinds: [CURRENT, LOCATIONS, POINT],
        expected: { outcome: 'miss', miss: layerMissing(withEmptySeatLayer) },
      },
    ];
  }),
  {
    name: 'the 2020 point contradicts itself (two congressional features for one point)',
    routes: currentGapWith((recorded) =>
      withFeatures(recorded.statehousePointGeographies, 'congressional', 2),
    ),
    kinds: [CURRENT, LOCATIONS, POINT],
    expected: { outcome: 'throws', violation: 'multiple-features', seat: 'congressional' },
  },
  {
    name: 'the 2020 point reports the previous Congress (CDSESSN 119)',
    routes: currentGapWith((recorded) =>
      withFeatureField(recorded.statehousePointGeographies, 'congressional', 'CDSESSN', '119'),
    ),
    kinds: [CURRENT, LOCATIONS, POINT],
    expected: { outcome: 'throws', violation: 'congress-session-mismatch', seat: 'congressional' },
  },
  {
    name: 'the 2020 point names an Indiana district that is not seeded',
    routes: currentGapWith((recorded) =>
      withFeatureField(recorded.statehousePointGeographies, 'congressional', 'GEOID', '1810'),
    ),
    kinds: [CURRENT, LOCATIONS, POINT],
    expected: { outcome: 'throws', violation: 'unknown-district', seat: 'congressional' },
  },
  {
    name: 'the 2020 point has a numeric GEOID',
    routes: currentGapWith((recorded) =>
      withFeatureField(recorded.statehousePointGeographies, 'congressional', 'GEOID', 1807),
    ),
    kinds: [CURRENT, LOCATIONS, POINT],
    expected: { outcome: 'throws', violation: 'malformed-feature', seat: 'congressional' },
  },
  {
    name: 'the 2020 point has a STATE that disagrees with its GEOID',
    routes: currentGapWith((recorded) =>
      withFeatureField(recorded.statehousePointGeographies, 'stateHouse', 'STATE', '39'),
    ),
    kinds: [CURRENT, LOCATIONS, POINT],
    expected: { outcome: 'throws', violation: 'inconsistent-feature', seat: 'stateHouse' },
  },
  {
    name: 'the 2020 point names a state-senate GEOID whose BASENAME disagrees',
    routes: currentGapWith((recorded) =>
      withFeatureField(recorded.statehousePointGeographies, 'stateSenate', 'BASENAME', '12'),
    ),
    kinds: [CURRENT, LOCATIONS, POINT],
    expected: { outcome: 'throws', violation: 'inconsistent-feature', seat: 'stateSenate' },
  },
];

describe('AC1, AC2, AC4, AC5: every scenario costs the requests it should, reports the right benchmark, and reads districts from Current only', () => {
  it.each(SCENARIOS)('$name', async (scenario) => {
    const cascade = cascadeOver(scenario.routes(recordings));
    const { expected } = scenario;
    if (expected.outcome === 'throws') {
      const thrown = await rejectionOf(cascade.run());
      expect(thrown).toBeInstanceOf(CensusGeographyContractError);
      expect((thrown as CensusGeographyContractError).violation).toBe(expected.violation);
      expect((thrown as CensusGeographyContractError).seat).toBe(expected.seat);
      expect(hasErrorCode(thrown, GEO_ERROR_CODES.GEO_CENSUS_CONTRACT_VIOLATION)).toBe(true);
      expect(
        findLeaks({ thrown: describeThrown(thrown) }, [
          ...pointLeakFragments(recordings.statehousePoint),
          ...LOCATION_REQUEST_FRAGMENTS,
          ...STATEHOUSE_ADDRESS_FRAGMENTS,
        ]),
      ).toEqual([]);
    } else {
      const outcome = await cascade.run();
      if (expected.outcome === 'resolved') {
        expect(resolutionOf(outcome).benchmark).toBe(expected.benchmark);
        expect(Object.keys(resolutionOf(outcome)).toSorted()).toEqual([
          'benchmark',
          'districts',
          'matchedAddress',
        ]);
      } else {
        expect(missOf(outcome)).toStrictEqual(expected.miss(recordings));
      }
      expect(
        findLeaks({ outcome: JSON.stringify(outcome) }, [
          ...pointLeakFragments(recordings.statehousePoint),
          ...LOCATION_REQUEST_FRAGMENTS,
          ...STATEHOUSE_ADDRESS_FRAGMENTS,
        ]),
      ).toEqual([]);
    }
    expect(cascade.routed.kinds()).toEqual(scenario.kinds);
    expectDistrictsOnlyFromCurrentVintage(cascade.routed.hrefs());
  });

  it('keeps every request kind covered by at least one scenario', () => {
    const covered = new Set(SCENARIOS.flatMap(({ kinds }) => kinds));
    expect([...covered].toSorted()).toEqual([...CASCADE_REQUEST_KINDS].toSorted());
  });
});

describe('AC2: the tag on a no-match names the lists searched, in order, and the other misses name the list that matched', () => {
  it('a final no-match carries benchmarksTried and no benchmark key; the list is frozen', async () => {
    const cascade = cascadeOver(
      statehouseGapRoutes(recordings, {
        fallbackLocations: respondJson(recordings.fallbackNoMatch),
      }),
    );
    const miss = missOf(await cascade.run());
    expect(miss.kind).toBe('no-match');
    if (miss.kind !== 'no-match') {
      return;
    }
    expect(Object.keys(miss).toSorted()).toEqual(['benchmarksTried', 'kind']);
    expect(miss.benchmarksTried).toEqual(['current', 'census2020']);
    expect(Object.isFrozen(miss.benchmarksTried)).toBe(true);
    expect(Object.isFrozen(miss)).toBe(true);
  });

  it('a second no-match gets the same list, not a list that grew', async () => {
    const http = createHttpClient({
      fetch: routedFetch(
        statehouseGapRoutes(recordings, {
          fallbackLocations: respondJson(recordings.fallbackNoMatch),
        }),
      ).fetch,
      clock: instantClock(FIXED_NOW),
    });
    const first = missOf(
      await resolveDistrictsForAddress(http, addressInputOf(STATEHOUSE_FIXTURE.input)),
    );
    const second = missOf(
      await resolveDistrictsForAddress(http, addressInputOf(STATEHOUSE_FIXTURE.input)),
    );
    expect(first).toStrictEqual({ kind: 'no-match', benchmarksTried: ['current', 'census2020'] });
    expect(second).toStrictEqual(first);
  });

  it('the invented address, replayed from its real recordings, misses on both lists in two requests', async () => {
    const spy = routedFetch({
      currentGeographies: replayFetch({ directory: GEOCODER_FIXTURE_DIRECTORY }),
      fallbackLocations: replayFetch({ directory: GEOCODER_FIXTURE_DIRECTORY }),
    });
    const http = createHttpClient({ fetch: spy.fetch, clock: instantClock(FIXED_NOW) });
    const outcome = await resolveDistrictsForAddress(http, addressInputOf(NO_MATCH_FIXTURE.input));
    expect(missOf(outcome)).toStrictEqual({
      kind: 'no-match',
      benchmarksTried: ['current', 'census2020'],
    });
    expect(spy.kinds()).toEqual([CURRENT, LOCATIONS]);
  });
});

/** One way a request can fail outright, and the stable code it must surface as. */
interface FailureScript {
  readonly name: string;
  readonly step: () => ReturnType<typeof respondJson>;
  readonly code: string;
  /** Fetch calls this request makes, retries included. */
  readonly fetchCalls: number;
}

const CENSUS_MAX_ATTEMPTS = CENSUS_POLICY.retry.maxAttempts;

const SHARED_FAILURES: ReadonlyArray<FailureScript> = [
  {
    name: 'HTTP 503 on every attempt',
    step: () =>
      inOrder(
        respondText('Service Unavailable', 503, 'text/plain'),
        respondText('Service Unavailable', 503, 'text/plain'),
      ),
    code: SHARED_ERROR_CODES.HTTP_RETRY_EXHAUSTED,
    fetchCalls: CENSUS_MAX_ATTEMPTS,
  },
  {
    name: 'HTTP 500 on every attempt',
    step: () =>
      inOrder(
        respondText('Server Error', 500, 'text/plain'),
        respondText('Server Error', 500, 'text/plain'),
      ),
    code: SHARED_ERROR_CODES.HTTP_RETRY_EXHAUSTED,
    fetchCalls: CENSUS_MAX_ATTEMPTS,
  },
  {
    name: 'HTTP 429 whose Retry-After exceeds the cap',
    step: () => respondRaw({ status: 429, body: '', headers: { 'retry-after': '3600' } }),
    code: SHARED_ERROR_CODES.HTTP_RETRY_EXHAUSTED,
    fetchCalls: 1,
  },
  {
    name: 'a network failure on every attempt',
    step: () => inOrder(failWithNetworkError(), failWithNetworkError()),
    code: SHARED_ERROR_CODES.HTTP_RETRY_EXHAUSTED,
    fetchCalls: CENSUS_MAX_ATTEMPTS,
  },
  {
    name: 'HTTP 400 (what a retired benchmark answers)',
    step: () => respondJson({ errors: ['Invalid benchmark in request'], status: '400' }, 400),
    code: SHARED_ERROR_CODES.HTTP_STATUS,
    fetchCalls: 1,
  },
  {
    name: 'HTTP 404',
    step: () => respondText('Not Found', 404, 'text/html'),
    code: SHARED_ERROR_CODES.HTTP_UNEXPECTED_MISS,
    fetchCalls: 1,
  },
  {
    name: 'a redirect (which is never followed)',
    step: () => respondRedirect(`${CENSUS_ORIGIN}/geocoder/elsewhere`, 301),
    code: SHARED_ERROR_CODES.HTTP_UNEXPECTED_MISS,
    fetchCalls: 1,
  },
  {
    name: 'HTTP 304',
    step: () => respondRaw({ status: 304, body: null }),
    code: SHARED_ERROR_CODES.HTTP_UNEXPECTED_MISS,
    fetchCalls: 1,
  },
  {
    name: 'an HTML 200',
    step: () => respondText('<html><body>blocked</body></html>', 200, 'text/html'),
    code: SHARED_ERROR_CODES.HTTP_UNEXPECTED_MISS,
    fetchCalls: 1,
  },
  {
    name: 'an empty 200',
    step: () =>
      respondRaw({ status: 200, body: '', headers: { 'content-type': 'application/json' } }),
    code: SHARED_ERROR_CODES.HTTP_UNEXPECTED_MISS,
    fetchCalls: 1,
  },
  {
    name: 'a 200 that is not JSON',
    step: () => respondText('not json{{{', 200, 'application/json'),
    code: SHARED_ERROR_CODES.HTTP_UNEXPECTED_MISS,
    fetchCalls: 1,
  },
  {
    name: 'JSON null',
    step: () => respondJson(null),
    code: SHARED_ERROR_CODES.HTTP_SCHEMA_MISMATCH,
    fetchCalls: 1,
  },
  {
    name: 'a JSON array',
    step: () => respondJson([]),
    code: SHARED_ERROR_CODES.HTTP_SCHEMA_MISMATCH,
    fetchCalls: 1,
  },
  {
    name: 'JSON with no result',
    step: () => respondJson({ errors: ['x'] }),
    code: SHARED_ERROR_CODES.HTTP_SCHEMA_MISMATCH,
    fetchCalls: 1,
  },
];

const LOCATIONS_ONLY_FAILURES: ReadonlyArray<FailureScript> = [
  {
    name: 'addressMatches that is not an array',
    step: () => respondJson({ result: { addressMatches: 'none' } }),
    code: SHARED_ERROR_CODES.HTTP_SCHEMA_MISMATCH,
    fetchCalls: 1,
  },
  {
    name: 'a result with no addressMatches',
    step: () => respondJson({ result: {} }),
    code: SHARED_ERROR_CODES.HTTP_SCHEMA_MISMATCH,
    fetchCalls: 1,
  },
];

const POINT_ONLY_FAILURES: ReadonlyArray<FailureScript> = [
  {
    name: 'a result with no geographies',
    step: () => respondJson({ result: {} }),
    code: SHARED_ERROR_CODES.HTTP_SCHEMA_MISMATCH,
    fetchCalls: 1,
  },
  {
    name: 'geographies that is not an object',
    step: () => respondJson({ result: { geographies: 'none' } }),
    code: SHARED_ERROR_CODES.HTTP_SCHEMA_MISMATCH,
    fetchCalls: 1,
  },
  {
    name: 'a layer that is not a list of features',
    step: () => respondJson({ result: { geographies: { '120th Congressional Districts': 'x' } } }),
    code: SHARED_ERROR_CODES.HTTP_SCHEMA_MISMATCH,
    fetchCalls: 1,
  },
];

function repeated(kind: CascadeRequestKind, times: number): ReadonlyArray<CascadeRequestKind> {
  return Array.from({ length: times }, () => kind);
}

describe('AC1, AC5: a request that fails after Current said no-match is a failure, never a no-match, and stops the cascade', () => {
  it.each([...SHARED_FAILURES, ...LOCATIONS_ONLY_FAILURES])(
    'the 2020 list answers with $name',
    async (failure) => {
      const cascade = cascadeOver(
        statehouseGapRoutes(recordings, { fallbackLocations: failure.step() }),
      );
      const thrown = await rejectionOf(cascade.run());
      expect(hasErrorCode(thrown, failure.code)).toBe(true);
      expect(cascade.routed.kinds()).toEqual([CURRENT, ...repeated(LOCATIONS, failure.fetchCalls)]);
      expect(
        findLeaks({ thrown: describeThrown(thrown) }, [
          ...STATEHOUSE_ADDRESS_FRAGMENTS,
          ...LOCATION_REQUEST_FRAGMENTS,
          ...pointLeakFragments(recordings.statehousePoint),
        ]),
      ).toEqual([]);
    },
  );

  it.each([...SHARED_FAILURES, ...POINT_ONLY_FAILURES])(
    'the point request answers with $name',
    async (failure) => {
      const cascade = cascadeOver(
        statehouseGapRoutes(recordings, { pointGeographies: failure.step() }),
      );
      const thrown = await rejectionOf(cascade.run());
      expect(hasErrorCode(thrown, failure.code)).toBe(true);
      expect(cascade.routed.kinds()).toEqual([
        CURRENT,
        LOCATIONS,
        ...repeated(POINT, failure.fetchCalls),
      ]);
      expect(
        findLeaks({ thrown: describeThrown(thrown) }, [
          ...STATEHOUSE_ADDRESS_FRAGMENTS,
          ...LOCATION_REQUEST_FRAGMENTS,
          ...pointLeakFragments(recordings.statehousePoint),
        ]),
      ).toEqual([]);
    },
  );

  it.each([...SHARED_FAILURES])(
    'Current answering with $name stops the lookup before the 2020 list is asked',
    async (failure) => {
      const cascade = cascadeOver({
        currentGeographies: failure.step(),
        fallbackLocations: respondJson(recordings.statehouseLocations),
        pointGeographies: respondJson(recordings.statehousePointGeographies),
      });
      const thrown = await rejectionOf(cascade.run());
      expect(hasErrorCode(thrown, failure.code)).toBe(true);
      expect(cascade.routed.kinds()).toEqual(repeated(CURRENT, failure.fetchCalls));
    },
  );

  it('the retry history of an exhausted request holds statuses and timings only, never anything from a body that echoes the location', async () => {
    const echoing = (status: number) =>
      respondFromUrl((url) => ({ status, body: url.search, contentType: 'text/plain' }));
    for (const [stage, kinds] of [
      ['fallbackLocations', [CURRENT, LOCATIONS, LOCATIONS]],
      ['pointGeographies', [CURRENT, LOCATIONS, POINT, POINT]],
    ] as const) {
      const step = inOrder(echoing(503), echoing(503));
      const cascade = cascadeOver(
        statehouseGapRoutes(
          recordings,
          stage === 'fallbackLocations' ? { fallbackLocations: step } : { pointGeographies: step },
        ),
      );
      const thrown = await rejectionOf(cascade.run());
      expect(thrown).toBeInstanceOf(HttpRetryExhaustedError);
      const { attempts } = thrown as HttpRetryExhaustedError;
      expect(attempts.map(({ outcome }) => outcome)).toEqual([
        { kind: 'status', status: 503, retryAfterMs: null },
        { kind: 'status', status: 503, retryAfterMs: null },
      ]);
      expect(cascade.routed.kinds()).toEqual(kinds);
      expect(
        findLeaks({ attempts: JSON.stringify(attempts) }, [
          ...pointLeakFragments(recordings.statehousePoint),
          ...LOCATION_REQUEST_FRAGMENTS,
          ...STATEHOUSE_ADDRESS_FRAGMENTS,
        ]),
      ).toEqual([]);
    }
  });

  it('an R2 timeout on every attempt is a retry-exhausted failure, and the point is never requested', async () => {
    vi.useFakeTimers();
    const cascade = cascadeOver(
      statehouseGapRoutes(recordings, {
        fallbackLocations: inOrder(hangUntilAborted(), hangUntilAborted()),
      }),
    );
    const pending = rejectionOf(cascade.run());
    for (let attempt = 0; attempt < CENSUS_MAX_ATTEMPTS; attempt += 1) {
      await vi.advanceTimersByTimeAsync(CENSUS_POLICY.timeoutMs);
    }
    const thrown = await pending;
    expect(thrown).toBeInstanceOf(HttpRetryExhaustedError);
    const { attempts } = thrown as HttpRetryExhaustedError;
    expect(attempts.map(({ outcome }) => outcome.kind)).toEqual(['timeout', 'timeout']);
    expect(cascade.routed.kinds()).toEqual([CURRENT, LOCATIONS, LOCATIONS]);
  });

  it('a point-request timeout on every attempt is a retry-exhausted failure naming no location', async () => {
    vi.useFakeTimers();
    const cascade = cascadeOver(
      statehouseGapRoutes(recordings, {
        pointGeographies: inOrder(hangUntilAborted(), hangUntilAborted()),
      }),
    );
    const pending = rejectionOf(cascade.run());
    for (let attempt = 0; attempt < CENSUS_MAX_ATTEMPTS; attempt += 1) {
      await vi.advanceTimersByTimeAsync(CENSUS_POLICY.timeoutMs);
    }
    const thrown = await pending;
    expect(thrown).toBeInstanceOf(HttpRetryExhaustedError);
    expect((thrown as HttpRetryExhaustedError).attempts.map(({ outcome }) => outcome.kind)).toEqual(
      ['timeout', 'timeout'],
    );
    expect(cascade.routed.kinds()).toEqual([CURRENT, LOCATIONS, POINT, POINT]);
    expect(
      findLeaks({ thrown: describeThrown(thrown) }, [
        ...pointLeakFragments(recordings.statehousePoint),
        ...LOCATION_REQUEST_FRAGMENTS,
      ]),
    ).toEqual([]);
  });

  it('typed errors keep their class and endpoint: no query on a point or locations endpoint', async () => {
    const locations = cascadeOver(
      statehouseGapRoutes(recordings, {
        fallbackLocations: inOrder(
          respondText('x', 503, 'text/plain'),
          respondText('x', 503, 'text/plain'),
        ),
      }),
    );
    const point = cascadeOver(
      statehouseGapRoutes(recordings, {
        pointGeographies: respondJson({ errors: ['bad'], status: '400' }, 400),
      }),
    );
    const locationsError = await rejectionOf(locations.run());
    const pointError = await rejectionOf(point.run());
    expect(locationsError).toBeInstanceOf(HttpRetryExhaustedError);
    expect((locationsError as HttpRetryExhaustedError).endpoint).toBe(
      `GET ${CENSUS_ORIGIN}/geocoder/locations/onelineaddress`,
    );
    expect(pointError).toBeInstanceOf(HttpStatusError);
    expect((pointError as HttpStatusError).endpoint).toBe(
      `GET ${CENSUS_ORIGIN}/geocoder/geographies/coordinates`,
    );
  });

  it('a schema mismatch on the 2020 list is an HttpSchemaMismatchError and a redirect or HTML body is an HttpMissError', async () => {
    const mismatch = cascadeOver(
      statehouseGapRoutes(recordings, { fallbackLocations: respondJson({ result: {} }) }),
    );
    const miss = cascadeOver(
      statehouseGapRoutes(recordings, {
        pointGeographies: respondText('<html></html>', 200, 'text/html'),
      }),
    );
    expect(await rejectionOf(mismatch.run())).toBeInstanceOf(HttpSchemaMismatchError);
    expect(await rejectionOf(miss.run())).toBeInstanceOf(HttpMissError);
  });
});

describe('AC5: retries happen under the host policy and a transient failure still resolves', () => {
  it('a 503 then the recording on the 2020 list still resolves, with one extra attempt and no extra request kind', async () => {
    const cascade = cascadeOver(
      statehouseGapRoutes(recordings, {
        fallbackLocations: inOrder(
          respondText('Service Unavailable', 503, 'text/plain'),
          respondJson(recordings.statehouseLocations),
        ),
      }),
    );
    const resolution = resolutionOf(await cascade.run());
    expect(resolution.benchmark).toBe('census2020');
    expect(cascade.routed.kinds()).toEqual([CURRENT, LOCATIONS, LOCATIONS, POINT]);
  });

  it('a 503 then the recording on the point request still resolves', async () => {
    const cascade = cascadeOver(
      statehouseGapRoutes(recordings, {
        pointGeographies: inOrder(
          respondText('Service Unavailable', 503, 'text/plain'),
          respondJson(recordings.statehousePointGeographies),
        ),
      }),
    );
    expect(resolutionOf(await cascade.run()).benchmark).toBe('census2020');
    expect(cascade.routed.kinds()).toEqual([CURRENT, LOCATIONS, POINT, POINT]);
  });

  it('a 429 with a short Retry-After on the point request is waited out, then resolves', async () => {
    const cascade = cascadeOver(
      statehouseGapRoutes(recordings, {
        pointGeographies: inOrder(
          respondRaw({ status: 429, body: '', headers: { 'retry-after': '1' } }),
          respondJson(recordings.statehousePointGeographies),
        ),
      }),
    );
    expect(resolutionOf(await cascade.run()).benchmark).toBe('census2020');
    expect(cascade.routed.kinds()).toEqual([CURRENT, LOCATIONS, POINT, POINT]);
  });

  it('a zero-match 2020 answer is fetched exactly once: no match is data, not a failure to retry', async () => {
    const cascade = cascadeOver(
      statehouseGapRoutes(recordings, {
        fallbackLocations: respondJson(recordings.fallbackNoMatch),
      }),
    );
    await cascade.run();
    expect(cascade.routed.kinds()).toEqual([CURRENT, LOCATIONS]);
  });

  it('shares one Census rate-limit bucket across all three requests: only the third waits, for one token', async () => {
    const sleeps: number[] = [];
    const base = instantClock(FIXED_NOW);
    const recordingClock: Clock = {
      now: base.now,
      sleep: (ms, signal) => {
        sleeps.push(ms);
        return base.sleep(ms, signal);
      },
    };
    const fallback = cascadeOver(statehouseGapRoutes(recordings), recordingClock);
    await fallback.run();
    const { tokensPerSecond } = CENSUS_POLICY.rateLimit;
    expect(sleeps).toEqual([Math.ceil(1000 / tokensPerSecond)]);

    sleeps.length = 0;
    const currentHit = cascadeOver(
      { currentGeographies: respondJson(recordings.statehouseCurrent) },
      recordingClock,
    );
    await currentHit.run();
    expect(sleeps).toEqual([]);
  });

  it('a miss on every benchmark fits inside the burst: two requests, no wait', async () => {
    const sleeps: number[] = [];
    const base = instantClock(FIXED_NOW);
    const cascade = cascadeOver(
      statehouseGapRoutes(recordings, {
        fallbackLocations: respondJson(recordings.fallbackNoMatch),
      }),
      {
        now: base.now,
        sleep: (ms, signal) => {
          sleeps.push(ms);
          return base.sleep(ms, signal);
        },
      },
    );
    await cascade.run();
    expect(sleeps).toEqual([]);
  });
});

describe('AC5: on the real clock the fallback adds one rate-limit wait of half a second before the point request', () => {
  it('sends the Current and 2020 requests at once, holds the point request for one token, then resolves', async () => {
    vi.useFakeTimers();
    const routed = routedFetch(statehouseGapRoutes(recordings));
    const http = createHttpClient({ fetch: routed.fetch });
    const pending = resolveDistrictsForAddress(http, addressInputOf(STATEHOUSE_FIXTURE.input));
    const halfSecondMs = 1000 / CENSUS_POLICY.rateLimit.tokensPerSecond;

    await vi.advanceTimersByTimeAsync(1);
    expect(routed.kinds()).toEqual([CURRENT, LOCATIONS]);
    await vi.advanceTimersByTimeAsync(halfSecondMs - 2);
    expect(routed.kinds()).toEqual([CURRENT, LOCATIONS]);
    await vi.advanceTimersByTimeAsync(1);
    expect(routed.kinds()).toEqual([CURRENT, LOCATIONS, POINT]);
    expect(resolutionOf(await pending).benchmark).toBe('census2020');
  });

  it('a Current hit and a miss on every benchmark never wait on the real clock either', async () => {
    vi.useFakeTimers();
    for (const routes of [
      { currentGeographies: respondJson(recordings.statehouseCurrent) },
      statehouseGapRoutes(recordings, {
        fallbackLocations: respondJson(recordings.fallbackNoMatch),
      }),
    ]) {
      const routed = routedFetch(routes);
      const http = createHttpClient({ fetch: routed.fetch });
      const pending = resolveDistrictsForAddress(http, addressInputOf(STATEHOUSE_FIXTURE.input));
      await vi.advanceTimersByTimeAsync(0);
      await pending;
      expect(vi.getTimerCount()).toBe(0);
    }
  });
});

describe('Ctrl-C at any point is an abort, and nothing is sent afterwards', () => {
  it('during the Current request: HttpAbortedError and no 2020 request', async () => {
    const controller = new AbortController();
    const cascade = cascadeOver(
      statehouseGapRoutes(recordings, { currentGeographies: hangUntilAborted() }),
    );
    const pending = rejectionOf(
      cascade.run(STATEHOUSE_FIXTURE.input, { signal: controller.signal }),
    );
    controller.abort(new Error('SIGINT'));
    expect(await pending).toBeInstanceOf(HttpAbortedError);
    expect(cascade.routed.kinds()).not.toContain(LOCATIONS);
    expect(cascade.routed.kinds()).not.toContain(POINT);
  });

  it('during the 2020 request: HttpAbortedError and no point request', async () => {
    const controller = new AbortController();
    const cascade = cascadeOver(
      statehouseGapRoutes(recordings, { fallbackLocations: hangUntilAborted() }),
    );
    const pending = rejectionOf(
      cascade.run(STATEHOUSE_FIXTURE.input, { signal: controller.signal }),
    );
    await vi.waitFor(() => expect(cascade.routed.kinds()).toEqual([CURRENT, LOCATIONS]));
    controller.abort(new Error('SIGINT'));
    expect(await pending).toBeInstanceOf(HttpAbortedError);
    expect(cascade.routed.kinds()).toEqual([CURRENT, LOCATIONS]);
  });

  it('during the point request: HttpAbortedError', async () => {
    const controller = new AbortController();
    const cascade = cascadeOver(
      statehouseGapRoutes(recordings, { pointGeographies: hangUntilAborted() }),
    );
    const pending = rejectionOf(
      cascade.run(STATEHOUSE_FIXTURE.input, { signal: controller.signal }),
    );
    await vi.waitFor(() => expect(cascade.routed.kinds()).toEqual([CURRENT, LOCATIONS, POINT]));
    controller.abort(new Error('SIGINT'));
    expect(await pending).toBeInstanceOf(HttpAbortedError);
  });

  it('while waiting for the rate limit before the point request: the point is never sent', async () => {
    const controller = new AbortController();
    const base = instantClock(FIXED_NOW);
    const cascade = cascadeOver(statehouseGapRoutes(recordings), {
      now: base.now,
      sleep: (ms, signal) => {
        controller.abort(new Error('SIGINT'));
        return base.sleep(ms, signal);
      },
    });
    const thrown = await rejectionOf(
      cascade.run(STATEHOUSE_FIXTURE.input, { signal: controller.signal }),
    );
    expect(thrown).toBeInstanceOf(HttpAbortedError);
    expect(cascade.routed.kinds()).toEqual([CURRENT, LOCATIONS]);
  });

  it('a signal that is already aborted sends nothing at all', async () => {
    const controller = new AbortController();
    controller.abort(new Error('SIGINT'));
    const cascade = cascadeOver(statehouseGapRoutes(recordings));
    const thrown = await rejectionOf(
      cascade.run(STATEHOUSE_FIXTURE.input, { signal: controller.signal }),
    );
    expect(thrown).toBeInstanceOf(HttpAbortedError);
    expect(cascade.routed.callCount()).toBe(0);
  });
});

describe('adversarial bodies from the 2020 list', () => {
  it('extra and unknown fields anywhere are ignored and change nothing', async () => {
    const [match] = recordings.statehouseLocations.result.addressMatches;
    if (match === undefined) {
      throw new Error('recording lost its match');
    }
    const noisy: RawLocationsBody = {
      ...recordings.statehouseLocations,
      unknownTopLevel: { nested: [1, 2, 3] },
      result: {
        ...recordings.statehouseLocations.result,
        unknownResultField: 'x',
        addressMatches: [
          {
            ...match,
            unknownMatchField: ['a'],
            tigerLine: { side: 'R', tigerLineId: '1', surprise: true },
            coordinates: { ...match.coordinates, z: 3 } as typeof match.coordinates,
          },
        ],
      },
    };
    const cascade = cascadeOver(
      statehouseGapRoutes(recordings, { fallbackLocations: respondJson(noisy) }),
    );
    const resolution = resolutionOf(await cascade.run());
    expect(codesOf(resolution)).toEqual(STATEHOUSE_CODES);
    expect(cascade.routed.hrefs()[2]).toBe(
      `${CENSUS_ORIGIN}/geocoder/geographies/coordinates?x=${recordings.statehousePoint.x}&y=${recordings.statehousePoint.y}&benchmark=Public_AR_Current&vintage=Current_Current&layers=54%2C56%2C58&format=json`,
    );
  });

  it('a match without coordinates is a schema mismatch, never a no-match, and no point request follows', async () => {
    const [match] = recordings.statehouseLocations.result.addressMatches;
    if (match === undefined) {
      throw new Error('recording lost its match');
    }
    const { coordinates: _dropped, ...withoutCoordinates } = match;
    const cascade = cascadeOver(
      statehouseGapRoutes(recordings, {
        fallbackLocations: respondJson({
          ...recordings.statehouseLocations,
          result: {
            ...recordings.statehouseLocations.result,
            addressMatches: [withoutCoordinates],
          },
        }),
      }),
    );
    const thrown = await rejectionOf(cascade.run());
    expect(thrown).toBeInstanceOf(HttpSchemaMismatchError);
    expect((thrown as HttpSchemaMismatchError).issues.map(({ path }) => path)).toContain(
      'result.addressMatches[0].coordinates',
    );
    expect(cascade.routed.kinds()).toEqual([CURRENT, LOCATIONS]);
  });

  it('two matches where one has no coordinates is still a schema mismatch (the envelope is checked before the count)', async () => {
    const [match] = recordings.statehouseLocations.result.addressMatches;
    if (match === undefined) {
      throw new Error('recording lost its match');
    }
    const { coordinates: _dropped, ...withoutCoordinates } = match;
    const cascade = cascadeOver(
      statehouseGapRoutes(recordings, {
        fallbackLocations: respondJson({
          ...recordings.statehouseLocations,
          result: {
            ...recordings.statehouseLocations.result,
            addressMatches: [match, withoutCoordinates],
          },
        }),
      }),
    );
    expect(await rejectionOf(cascade.run())).toBeInstanceOf(HttpSchemaMismatchError);
    expect(cascade.routed.kinds()).toEqual([CURRENT, LOCATIONS]);
  });

  it('a match without a matched address is a schema mismatch', async () => {
    const [match] = recordings.statehouseLocations.result.addressMatches;
    if (match === undefined) {
      throw new Error('recording lost its match');
    }
    const { matchedAddress: _dropped, ...withoutAddress } = match;
    const cascade = cascadeOver(
      statehouseGapRoutes(recordings, {
        fallbackLocations: respondJson({
          ...recordings.statehouseLocations,
          result: { ...recordings.statehouseLocations.result, addressMatches: [withoutAddress] },
        }),
      }),
    );
    expect(await rejectionOf(cascade.run())).toBeInstanceOf(HttpSchemaMismatchError);
  });

  it.each([
    ['a longitude past 180', { x: 180.5, y: 39.7 }],
    ['a longitude below -180', { x: -180.5, y: 39.7 }],
    ['a latitude past 90', { x: -86.1, y: 90.5 }],
    ['a latitude below -90', { x: -86.1, y: -90.5 }],
    ['coordinates as strings', { x: '-86.1', y: '39.7' }],
    ['null coordinates', { x: null, y: null }],
    ['a missing latitude', { x: -86.1 }],
    ['an empty coordinates object', {}],
  ])(
    '%s is a schema mismatch whose message and context hold no coordinate value',
    async (_name, coordinates) => {
      const [match] = recordings.statehouseLocations.result.addressMatches;
      if (match === undefined) {
        throw new Error('recording lost its match');
      }
      const cascade = cascadeOver(
        statehouseGapRoutes(recordings, {
          fallbackLocations: respondJson({
            ...recordings.statehouseLocations,
            result: {
              ...recordings.statehouseLocations.result,
              addressMatches: [{ ...match, coordinates }],
            },
          }),
        }),
      );
      const thrown = await rejectionOf(cascade.run());
      expect(thrown).toBeInstanceOf(HttpSchemaMismatchError);
      expect(
        findLeaks({ thrown: describeThrown(thrown) }, ['180.5', '90.5', '-86.1', '39.7']),
      ).toEqual([]);
      expect(cascade.routed.kinds()).toEqual([CURRENT, LOCATIONS]);
    },
  );

  it('an overflowing longitude (1e999 parses to Infinity) is a schema mismatch, not a request for Infinity', async () => {
    const cascade = cascadeOver(
      statehouseGapRoutes(recordings, {
        fallbackLocations: respondText(
          '{"result":{"addressMatches":[{"matchedAddress":"X","coordinates":{"x":1e999,"y":39.7}}]}}',
          200,
          'application/json',
        ),
      }),
    );
    expect(await rejectionOf(cascade.run())).toBeInstanceOf(HttpSchemaMismatchError);
    expect(cascade.routed.kinds()).toEqual([CURRENT, LOCATIONS]);
  });

  it('two matches are ambiguous with a count only: neither candidate, address nor point survives', async () => {
    const cascade = cascadeOver(
      statehouseGapRoutes(recordings, {
        fallbackLocations: respondJson(withLocationMatchCount(recordings.statehouseLocations, 2)),
      }),
    );
    const miss = missOf(await cascade.run());
    expect(miss).toStrictEqual({ kind: 'ambiguous', matchCount: 2, benchmark: 'census2020' });
    expect(Object.keys(miss).toSorted()).toEqual(['benchmark', 'kind', 'matchCount']);
    expect(cascade.routed.kinds()).toEqual([CURRENT, LOCATIONS]);
  });
});

describe('adversarial bodies from the point request', () => {
  it('extra layers, extra fields and no point echo at all change nothing', async () => {
    const { result } = recordings.statehousePointGeographies;
    const noisy: RawPointGeographiesBody = {
      result: {
        geographies: {
          ...result.geographies,
          'Unified School Districts': [{ GEOID: '1800001', NAME: 'Somewhere Schools' }],
          'Census Tracts': [],
        },
        extraTopLevelField: true,
      },
    };
    const cascade = cascadeOver(
      statehouseGapRoutes(recordings, { pointGeographies: respondJson(noisy) }),
    );
    const resolution = resolutionOf(await cascade.run());
    expect(codesOf(resolution)).toEqual(STATEHOUSE_CODES);
  });

  it('two Congress layers at the point is a contract violation, not a pick', async () => {
    const { result } = recordings.statehousePointGeographies;
    const congressional = result.geographies['120th Congressional Districts'] ?? [];
    const duplicated: RawPointGeographiesBody = {
      ...recordings.statehousePointGeographies,
      result: {
        ...result,
        geographies: {
          ...result.geographies,
          '119th Congressional Districts': congressional.map((feature) => ({
            ...feature,
            CDSESSN: '119',
          })),
        },
      },
    };
    const cascade = cascadeOver(
      statehouseGapRoutes(recordings, { pointGeographies: respondJson(duplicated) }),
    );
    const thrown = await rejectionOf(cascade.run());
    expect(thrown).toBeInstanceOf(CensusGeographyContractError);
    expect((thrown as CensusGeographyContractError).violation).toBe('duplicate-layer');
  });
});

describe('re-runs and concurrency: the cascade holds no state between lookups', () => {
  it('the same lookup run twice on one client gives the same answer and the same requests', async () => {
    const routed = routedFetch(statehouseGapRoutes(recordings));
    const http = createHttpClient({ fetch: routed.fetch, clock: instantClock(FIXED_NOW) });
    const address = addressInputOf(STATEHOUSE_FIXTURE.input);
    const first = resolutionOf(await resolveDistrictsForAddress(http, address));
    const second = resolutionOf(await resolveDistrictsForAddress(http, address));
    expect(codesOf(second)).toEqual(codesOf(first));
    expect(second.districts).toEqual(first.districts);
    expect(second.benchmark).toBe(first.benchmark);
    expect(second.matchedAddress.reveal()).toBe(first.matchedAddress.reveal());
    expect(routed.kinds()).toEqual([CURRENT, LOCATIONS, POINT, CURRENT, LOCATIONS, POINT]);
    expect(routed.hrefs().slice(0, 3)).toEqual(routed.hrefs().slice(3));
  });

  it('a Current hit after a fallback hit is not touched by the fallback', async () => {
    const statehouse = recordings.statehouseCurrent;
    const routed = routedFetch({
      currentGeographies: (url, init) =>
        url.searchParams.get('address') === STATEHOUSE_FIXTURE.input
          ? respondJson(recordings.currentNoMatch)(url, init)
          : respondJson(statehouse)(url, init),
      fallbackLocations: respondJson(recordings.statehouseLocations),
      pointGeographies: respondJson(recordings.statehousePointGeographies),
    });
    const http = createHttpClient({ fetch: routed.fetch, clock: instantClock(FIXED_NOW) });
    const fallback = resolutionOf(
      await resolveDistrictsForAddress(http, addressInputOf(STATEHOUSE_FIXTURE.input)),
    );
    const direct = resolutionOf(
      await resolveDistrictsForAddress(http, addressInputOf(WEST_OHIO_STREET_FIXTURE.input)),
    );
    expect(fallback.benchmark).toBe('census2020');
    expect(direct.benchmark).toBe('current');
    expect(routed.kinds()).toEqual([CURRENT, LOCATIONS, POINT, CURRENT]);
  });

  it('two fallback lookups at once each resolve their own point (no point crosses between them)', async () => {
    const allenCurrent = await loadRecordedGeocoderBody(ALLEN_COUNTY_COURTHOUSE_FIXTURE.input);
    const [allenMatch] = allenCurrent.result.addressMatches;
    const [statehouseMatch] = recordings.statehouseLocations.result.addressMatches;
    if (allenMatch === undefined || statehouseMatch === undefined) {
      throw new Error('recordings lost their match');
    }
    // A round synthetic point for the second lookup: not a recorded location, and nobody's home.
    const secondPoint = { x: -85.1, y: 41.1 };
    const secondLocations: RawLocationsBody = {
      ...recordings.statehouseLocations,
      result: {
        ...recordings.statehouseLocations.result,
        addressMatches: [
          {
            ...statehouseMatch,
            matchedAddress: ALLEN_COUNTY_COURTHOUSE_FIXTURE.expected.matchedAddress,
            coordinates: secondPoint,
          },
        ],
      },
    };
    const allenPointBody: RawPointGeographiesBody = {
      result: { geographies: allenMatch.geographies },
    };
    const routed = routedFetch({
      currentGeographies: respondJson(recordings.currentNoMatch),
      fallbackLocations: (url, init) =>
        url.searchParams.get('address') === STATEHOUSE_FIXTURE.input
          ? respondJson(recordings.statehouseLocations)(url, init)
          : respondJson(secondLocations)(url, init),
      pointGeographies: (url, init) =>
        url.searchParams.get('x') === String(recordings.statehousePoint.x)
          ? respondJson(recordings.statehousePointGeographies)(url, init)
          : respondJson(allenPointBody)(url, init),
    });
    const http = createHttpClient({ fetch: routed.fetch, clock: instantClock(FIXED_NOW) });
    const [statehouse, allen] = await Promise.all([
      resolveDistrictsForAddress(http, addressInputOf(STATEHOUSE_FIXTURE.input)),
      resolveDistrictsForAddress(http, addressInputOf(ALLEN_COUNTY_COURTHOUSE_FIXTURE.input)),
    ]);
    expect(codesOf(resolutionOf(statehouse))).toEqual(STATEHOUSE_FIXTURE.expected.codes);
    expect(codesOf(resolutionOf(allen))).toEqual(ALLEN_COUNTY_COURTHOUSE_FIXTURE.expected.codes);
    expect(resolutionOf(statehouse).matchedAddress.reveal()).toBe(STATEHOUSE_MATCHED_ADDRESS);
    expect(resolutionOf(allen).matchedAddress.reveal()).toBe(
      ALLEN_COUNTY_COURTHOUSE_FIXTURE.expected.matchedAddress,
    );
    const pointHrefs = routed
      .requests()
      .filter(({ kind }) => kind === POINT)
      .map(({ href }) => new URL(href).searchParams.get('x'));
    expect(pointHrefs.toSorted()).toEqual(
      [String(recordings.statehousePoint.x), String(secondPoint.x)].toSorted(),
    );
  });
});

describe('address length at the boundary: the same text goes to both lists', () => {
  it('a 100-character address is sent unchanged on R1 and R2', async () => {
    const hundred = `${'A'.repeat(100 - ', IN 46204'.length)}, IN 46204`;
    expect(hundred).toHaveLength(100);
    const cascade = cascadeOver(
      statehouseGapRoutes(recordings, {
        fallbackLocations: respondJson(recordings.fallbackNoMatch),
      }),
    );
    await cascade.run(hundred);
    const [first, second] = cascade.routed.hrefs().map((href) => new URL(href));
    expect(first?.searchParams.get('address')).toBe(hundred);
    expect(second?.searchParams.get('address')).toBe(hundred);
  });
});
