import {
  createHttpClient,
  type FetchFunction,
  HttpAbortedError,
  HttpRetryExhaustedError,
  HttpSchemaMismatchError,
  instantClock,
  type Result,
  replayFetch,
} from '@just-us/shared';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { CENSUS_DISTRICT_SEATS } from '../districts/district-seats.js';
import type { DistrictResolution, ResolutionMiss } from '../districts/resolve-districts.js';
import { CensusGeographyContractError } from '../errors.js';
import {
  type FetchStep,
  hangUntilAborted,
  respondJson,
  respondText,
  type ScriptedFetch,
  scriptedFetch,
  spyOnFetch,
} from '../testing/fake-fetch.js';
import {
  NO_MATCH_FIXTURE,
  STATEHOUSE_FALLBACK_PATH_FIXTURE,
  STATEHOUSE_FIXTURE,
  WEST_OHIO_STREET_FIXTURE,
} from '../testing/geocoder-fixture-addresses.js';
import {
  currentGapFetch,
  fixtureAddressInput,
  GEOCODER_FIXTURE_DIRECTORY,
  loadRecordedGeocoderBody,
  loadRecordedLocationsBody,
  type RawGeocoderBody,
  type RawLocationsBody,
  type RawPointGeographiesBody,
  withFeatures,
  withLocationMatchCount,
  withMatches,
  withoutLayer,
  withPlaceholderFeature,
  withStateFips,
} from '../testing/geocoder-fixtures.js';
import { resolveDistrictsForAddress } from './resolve-districts-for-address.js';

const FIXED_NOW = Date.parse('2026-10-03T15:00:00Z');

/** R1, R2 and R3 for the Statehouse (design §8.2), written out. */
const STATEHOUSE_CURRENT_URL =
  'https://geocoding.geo.census.gov/geocoder/geographies/onelineaddress?address=200+W+Washington+St%2C+Indianapolis%2C+IN+46204&benchmark=Public_AR_Current&vintage=Current_Current&layers=54%2C56%2C58&format=json';
const STATEHOUSE_LOCATIONS_URL =
  'https://geocoding.geo.census.gov/geocoder/locations/onelineaddress?address=200+W+Washington+St%2C+Indianapolis%2C+IN+46204&benchmark=Public_AR_Census2020&format=json';
const STATEHOUSE_POINT_URL =
  'https://geocoding.geo.census.gov/geocoder/geographies/coordinates?x=-86.161791915136&y=39.767217599485&benchmark=Public_AR_Current&vintage=Current_Current&layers=54%2C56%2C58&format=json';
/** R1 and R2 for the invented address. */
const INVENTED_CURRENT_URL =
  'https://geocoding.geo.census.gov/geocoder/geographies/onelineaddress?address=1+Nonexistent+Fixture+Way%2C+Indianapolis%2C+IN+46204&benchmark=Public_AR_Current&vintage=Current_Current&layers=54%2C56%2C58&format=json';
const INVENTED_LOCATIONS_URL =
  'https://geocoding.geo.census.gov/geocoder/locations/onelineaddress?address=1+Nonexistent+Fixture+Way%2C+Indianapolis%2C+IN+46204&benchmark=Public_AR_Census2020&format=json';

/** What no error message or context may contain: digit runs of the 2020 point, and its query. */
const POINT_FRAGMENTS = [
  '161791915136',
  '767217599485',
  '-86.1617',
  '39.7672',
  '-86.16',
  '39.76',
  '?x=',
  '&y=',
] as const;

let statehouse: RawGeocoderBody;
let westOhio: RawGeocoderBody;
/** The recorded Current no-match body of the invented address: R1's answer in a simulated gap. */
let currentNoMatch: RawGeocoderBody;
let statehouseIn2020: RawLocationsBody;
let inventedIn2020: RawLocationsBody;

beforeAll(async () => {
  statehouse = await loadRecordedGeocoderBody(STATEHOUSE_FIXTURE.input);
  westOhio = await loadRecordedGeocoderBody(WEST_OHIO_STREET_FIXTURE.input);
  currentNoMatch = await loadRecordedGeocoderBody(NO_MATCH_FIXTURE.input);
  statehouseIn2020 = await loadRecordedLocationsBody(
    STATEHOUSE_FALLBACK_PATH_FIXTURE.input,
    'census2020',
  );
  inventedIn2020 = await loadRecordedLocationsBody(NO_MATCH_FIXTURE.input, 'census2020');
});

function replay(): FetchFunction {
  return replayFetch({ directory: GEOCODER_FIXTURE_DIRECTORY });
}

/** A Current gap for the Statehouse over the real recordings (design §8.3). */
function statehouseGap(
  transformPointGeographies?: (body: RawPointGeographiesBody) => RawPointGeographiesBody,
): FetchFunction {
  return currentGapFetch({
    fetch: replay(),
    gapInput: STATEHOUSE_FIXTURE.input,
    noMatchBody: currentNoMatch,
    transformPointGeographies,
  });
}

interface CascadeRun {
  readonly outcome: Result<DistrictResolution, ResolutionMiss>;
  readonly spy: ScriptedFetch;
}

async function runCascade(fetch: FetchFunction, input: string): Promise<CascadeRun> {
  const spy = spyOnFetch(fetch);
  const http = createHttpClient({ fetch: spy.fetch, clock: instantClock(FIXED_NOW) });
  const outcome = await resolveDistrictsForAddress(http, fixtureAddressInput(input));
  return { outcome, spy };
}

interface FailedRun {
  readonly error: unknown;
  readonly spy: ScriptedFetch;
}

async function failCascade(fetch: FetchFunction, input: string): Promise<FailedRun> {
  const spy = spyOnFetch(fetch);
  const http = createHttpClient({ fetch: spy.fetch, clock: instantClock(FIXED_NOW) });
  try {
    await resolveDistrictsForAddress(http, fixtureAddressInput(input));
  } catch (error) {
    return { error, spy };
  }
  throw new Error('expected the cascade to throw');
}

function resolutionOf(run: CascadeRun): DistrictResolution {
  if (!run.outcome.ok) {
    throw new Error(`expected a resolution, got ${JSON.stringify(run.outcome.error)}`);
  }
  return run.outcome.value;
}

function missOf(run: CascadeRun): ResolutionMiss {
  if (run.outcome.ok) {
    throw new Error('expected a miss, got a resolution');
  }
  return run.outcome.error;
}

/** Scripted answers: R1 the recorded Current no-match, then `rest`. */
function afterCurrentNoMatch(...rest: ReadonlyArray<FetchStep>): FetchFunction {
  return scriptedFetch([respondJson(currentNoMatch), ...rest]).fetch;
}

/** The recorded 2020 location with one coordinate replaced (deliberately invalid input). */
function withFirstCoordinate(body: RawLocationsBody, axis: 'x' | 'y', value: unknown): unknown {
  const [first, ...rest] = body.result.addressMatches;
  if (first === undefined) {
    throw new Error('the recorded 2020 location has no match');
  }
  return {
    ...body,
    result: {
      ...body.result,
      addressMatches: [{ ...first, coordinates: { ...first.coordinates, [axis]: value } }, ...rest],
    },
  };
}

function withoutDistrictLayers(body: RawPointGeographiesBody): RawPointGeographiesBody {
  return withoutLayer(
    withoutLayer(withoutLayer(body, 'congressional'), 'stateSenate'),
    'stateHouse',
  );
}

function expectPointFree(error: unknown): void {
  const serialized = JSON.stringify({
    message: error instanceof Error ? error.message : String(error),
    context: error instanceof Error && 'context' in error ? error.context : null,
  }).toLowerCase();
  for (const fragment of POINT_FRAGMENTS) {
    expect(serialized).not.toContain(fragment);
  }
}

describe('resolveDistrictsForAddress over recorded exchanges (AC 4)', () => {
  it('orders R1 → R2 → R3, each by its exact URL', async () => {
    const { spy } = await runCascade(statehouseGap(), STATEHOUSE_FIXTURE.input);
    expect(spy.requestedUrls()).toEqual([
      STATEHOUSE_CURRENT_URL,
      STATEHOUSE_LOCATIONS_URL,
      STATEHOUSE_POINT_URL,
    ]);
  });

  it('resolves a Current miss through the 2020 list to the Current districts 7 / 46 / 97', async () => {
    const run = await runCascade(statehouseGap(), STATEHOUSE_FIXTURE.input);
    const resolution = resolutionOf(run);
    const { censusGeoids, mapVintage, ...codes } = resolution.districts;
    expect(codes).toEqual(STATEHOUSE_FALLBACK_PATH_FIXTURE.expected.codes);
    expect(censusGeoids).toEqual(STATEHOUSE_FALLBACK_PATH_FIXTURE.expected.censusGeoids);
    expect(mapVintage).toEqual({
      congressNumber: 120,
      stateSenateMapYear: 2026,
      stateHouseMapYear: 2026,
    });
    expect(resolution.benchmark).toBe('census2020');
    expect(resolution.matchedAddress.reveal()).toBe(
      STATEHOUSE_FALLBACK_PATH_FIXTURE.expected.matchedAddress,
    );
    expect(run.spy.callCount()).toBe(3);
  });

  it('stops at Current on a Current hit: one request, tagged current', async () => {
    const run = await runCascade(replay(), STATEHOUSE_FIXTURE.input);
    expect(resolutionOf(run).benchmark).toBe('current');
    expect(run.spy.requestedUrls()).toEqual([STATEHOUSE_CURRENT_URL]);
  });

  it('reports a miss on every benchmark as no-match over both lists, without a coordinates request', async () => {
    const run = await runCascade(replay(), NO_MATCH_FIXTURE.input);
    expect(missOf(run)).toEqual({ kind: 'no-match', benchmarksTried: ['current', 'census2020'] });
    expect(run.spy.requestedUrls()).toEqual([INVENTED_CURRENT_URL, INVENTED_LOCATIONS_URL]);
  });

  it('reports a 2020 match whose point lies outside Indiana as outside-indiana, tagged census2020', async () => {
    const run = await runCascade(
      statehouseGap((body) => withStateFips(body, '39')),
      STATEHOUSE_FIXTURE.input,
    );
    expect(missOf(run)).toEqual({
      kind: 'outside-indiana',
      stateFips: '39',
      benchmark: 'census2020',
    });
    expect(run.spy.callCount()).toBe(3);
  });

  it.each([
    ['congressional', '18ZZ'],
    ['stateSenate', '18ZZZ'],
    ['stateHouse', '18ZZZ'],
  ] as const)(
    'reports a 2020 match on a %s placeholder (%s) in the Current vintage',
    async (seat, censusGeoid) => {
      const run = await runCascade(
        statehouseGap((body) => withPlaceholderFeature(body, seat)),
        STATEHOUSE_FIXTURE.input,
      );
      expect(missOf(run)).toEqual({
        kind: 'placeholder-district',
        seat,
        censusGeoid,
        benchmark: 'census2020',
      });
      expect(run.spy.callCount()).toBe(3);
    },
  );

  it('reports several 2020 matches as ambiguous, without a coordinates request', async () => {
    const run = await runCascade(
      afterCurrentNoMatch(respondJson(withLocationMatchCount(statehouseIn2020, 2))),
      STATEHOUSE_FIXTURE.input,
    );
    expect(missOf(run)).toEqual({ kind: 'ambiguous', matchCount: 2, benchmark: 'census2020' });
    expect(run.spy.callCount()).toBe(2);
  });

  it('reports a 2020 point with no district layer as layer-missing with no keys', async () => {
    const run = await runCascade(statehouseGap(withoutDistrictLayers), STATEHOUSE_FIXTURE.input);
    expect(missOf(run)).toEqual({
      kind: 'layer-missing',
      seat: 'congressional',
      presentLayerKeys: [],
      benchmark: 'census2020',
    });
  });
});

describe('the cascade never asks for non-Current geographies (AC 1)', () => {
  it('reads districts only under Public_AR_Current / Current_Current, and uses Census2020 for locations only', async () => {
    const runs = [
      await runCascade(statehouseGap(), STATEHOUSE_FIXTURE.input),
      await runCascade(replay(), STATEHOUSE_FIXTURE.input),
      await runCascade(replay(), NO_MATCH_FIXTURE.input),
      await runCascade(
        statehouseGap((body) => withStateFips(body, '39')),
        STATEHOUSE_FIXTURE.input,
      ),
      ...(await Promise.all(
        CENSUS_DISTRICT_SEATS.map((seat) =>
          runCascade(
            statehouseGap((body) => withPlaceholderFeature(body, seat)),
            STATEHOUSE_FIXTURE.input,
          ),
        ),
      )),
      await runCascade(statehouseGap(withoutDistrictLayers), STATEHOUSE_FIXTURE.input),
      await runCascade(
        afterCurrentNoMatch(respondJson(withLocationMatchCount(statehouseIn2020, 2))),
        STATEHOUSE_FIXTURE.input,
      ),
    ];
    const urls = runs.flatMap((run) => run.spy.requestedUrls()).map((href) => new URL(href));
    expect(urls.length).toBeGreaterThan(10);
    for (const url of urls) {
      const query = url.searchParams;
      if (url.pathname.includes('/geographies/')) {
        expect(query.get('benchmark')).toBe('Public_AR_Current');
        expect(query.get('vintage')).toBe('Current_Current');
        expect(query.get('layers')).toBe('54,56,58');
      } else {
        expect(url.pathname).toBe('/geocoder/locations/onelineaddress');
        expect(query.get('benchmark')).toBe('Public_AR_Census2020');
        expect(query.has('vintage')).toBe(false);
      }
      for (const forbidden of ['Census2020_', 'Census2010_', 'ACS']) {
        expect(url.href).not.toContain(forbidden);
      }
    }
  });
});

describe('request counts: the fallback adds at most two requests, only on a miss (AC 5)', () => {
  it.each([
    ['a Current hit', () => replay(), STATEHOUSE_FIXTURE.input, 1],
    [
      'Current ambiguity',
      () => scriptedFetch([respondJson(withMatches(statehouse, westOhio))]).fetch,
      STATEHOUSE_FIXTURE.input,
      1,
    ],
    [
      'a Current match outside Indiana',
      () => scriptedFetch([respondJson(withStateFips(statehouse, '39'))]).fetch,
      STATEHOUSE_FIXTURE.input,
      1,
    ],
    [
      'a Current placeholder',
      () => scriptedFetch([respondJson(withPlaceholderFeature(statehouse, 'stateHouse'))]).fetch,
      STATEHOUSE_FIXTURE.input,
      1,
    ],
    [
      'a Current missing layer',
      () => scriptedFetch([respondJson(withoutLayer(statehouse, 'stateSenate'))]).fetch,
      STATEHOUSE_FIXTURE.input,
      1,
    ],
    ['a miss everywhere', () => replay(), NO_MATCH_FIXTURE.input, 2],
    [
      'Census2020 ambiguity',
      () => afterCurrentNoMatch(respondJson(withLocationMatchCount(statehouseIn2020, 2))),
      STATEHOUSE_FIXTURE.input,
      2,
    ],
    ['a Census2020 hit', () => statehouseGap(), STATEHOUSE_FIXTURE.input, 3],
    [
      'a Census2020 hit on a ZZZ placeholder',
      () => statehouseGap((body) => withPlaceholderFeature(body, 'stateHouse')),
      STATEHOUSE_FIXTURE.input,
      3,
    ],
    [
      'a Census2020 hit outside Indiana',
      () => statehouseGap((body) => withStateFips(body, '39')),
      STATEHOUSE_FIXTURE.input,
      3,
    ],
  ] as const)('%s takes %i request(s)', async (_title, fetch, input, requests) => {
    const run = await runCascade(fetch(), input);
    expect(run.spy.callCount()).toBe(requests);
  });

  it('fetches a recorded 2020 no-match exactly once: no match is never retried', async () => {
    const run = await runCascade(
      scriptedFetch([
        respondJson(currentNoMatch),
        respondJson(inventedIn2020),
        respondJson(inventedIn2020),
      ]).fetch,
      NO_MATCH_FIXTURE.input,
    );
    expect(missOf(run).kind).toBe('no-match');
    expect(run.spy.callCount()).toBe(2);
  });

  it('throws after two Current attempts and never sends R2', async () => {
    const { error, spy } = await failCascade(
      scriptedFetch([
        respondText('Service Unavailable', 503, 'text/plain'),
        respondText('Service Unavailable', 503, 'text/plain'),
      ]).fetch,
      STATEHOUSE_FIXTURE.input,
    );
    expect(error).toBeInstanceOf(HttpRetryExhaustedError);
    expect(spy.requestedUrls()).toEqual([STATEHOUSE_CURRENT_URL, STATEHOUSE_CURRENT_URL]);
  });

  it('throws after two R2 attempts, never sends R3, and never turns the failure into a no-match', async () => {
    const { error, spy } = await failCascade(
      afterCurrentNoMatch(
        respondText('Service Unavailable', 503, 'text/plain'),
        respondText('Service Unavailable', 503, 'text/plain'),
      ),
      STATEHOUSE_FIXTURE.input,
    );
    expect(error).toBeInstanceOf(HttpRetryExhaustedError);
    expect(spy.requestedUrls()).toEqual([
      STATEHOUSE_CURRENT_URL,
      STATEHOUSE_LOCATIONS_URL,
      STATEHOUSE_LOCATIONS_URL,
    ]);
  });
});

describe('errors on the fallback path carry no point (AC 3)', () => {
  it('R3 503 twice → HttpRetryExhaustedError with a query-free endpoint', async () => {
    const { error } = await failCascade(
      afterCurrentNoMatch(
        respondJson(statehouseIn2020),
        respondText('Service Unavailable', 503, 'text/plain'),
        respondText('Service Unavailable', 503, 'text/plain'),
      ),
      STATEHOUSE_FIXTURE.input,
    );
    expect(error).toBeInstanceOf(HttpRetryExhaustedError);
    if (error instanceof HttpRetryExhaustedError) {
      expect(error.endpoint).toBe(
        'GET https://geocoding.geo.census.gov/geocoder/geographies/coordinates',
      );
    }
    expectPointFree(error);
  });

  it('an R3 body {"result":{}} → HttpSchemaMismatchError', async () => {
    const { error } = await failCascade(
      afterCurrentNoMatch(respondJson(statehouseIn2020), respondJson({ result: {} })),
      STATEHOUSE_FIXTURE.input,
    );
    expect(error).toBeInstanceOf(HttpSchemaMismatchError);
    expectPointFree(error);
  });

  it.each([
    ['a non-numeric x', 'abc'],
    ['an out-of-range x', 200],
  ])('an R2 body with %s → HttpSchemaMismatchError at the coordinate path', async (_title, x) => {
    const { error, spy } = await failCascade(
      afterCurrentNoMatch(respondJson(withFirstCoordinate(statehouseIn2020, 'x', x))),
      STATEHOUSE_FIXTURE.input,
    );
    expect(error).toBeInstanceOf(HttpSchemaMismatchError);
    if (error instanceof HttpSchemaMismatchError) {
      expect(error.issues.map((issue) => issue.path)).toEqual([
        'result.addressMatches[0].coordinates.x',
      ]);
    }
    expect(spy.callCount()).toBe(2);
    expectPointFree(error);
  });

  it('two features at the point (R3) → CensusGeographyContractError', async () => {
    const { error } = await failCascade(
      statehouseGap((body) => withFeatures(body, 'stateHouse', 2)),
      STATEHOUSE_FIXTURE.input,
    );
    expect(error).toBeInstanceOf(CensusGeographyContractError);
    expect(error).toMatchObject({ violation: 'multiple-features', seat: 'stateHouse' });
    expectPointFree(error);
  });

  it('a Ctrl-C during R2 → HttpAbortedError, and R3 is never sent', async () => {
    const steps = scriptedFetch([respondJson(currentNoMatch), hangUntilAborted()]);
    const http = createHttpClient({ fetch: steps.fetch, clock: instantClock(FIXED_NOW) });
    const controller = new AbortController();
    const pending = resolveDistrictsForAddress(
      http,
      fixtureAddressInput(STATEHOUSE_FIXTURE.input),
      {
        signal: controller.signal,
      },
    ).then(
      () => new Error('expected the cascade to be aborted'),
      (error: unknown) => error,
    );
    await vi.waitFor(() => expect(steps.callCount()).toBe(2));
    controller.abort();
    const error = await pending;
    expect(error).toBeInstanceOf(HttpAbortedError);
    expect(steps.callCount()).toBe(2);
    expectPointFree(error);
  });
});
