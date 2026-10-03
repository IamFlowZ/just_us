import {
  createHttpClient,
  DEFAULT_HOST_POLICIES,
  HttpAbortedError,
  HttpMissError,
  HttpRetryExhaustedError,
  HttpSchemaMismatchError,
  HttpStatusError,
  instantClock,
  KNOWN_HOSTS,
  replayFetch,
  unwrapOrThrow,
} from '@just-us/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { type AddressInput, parseAddressInput } from '../address-input.js';
import { resolveDistricts } from '../districts/resolve-districts.js';
import {
  type FetchStep,
  failWithNetworkError,
  hangUntilAborted,
  respondJson,
  respondText,
  scriptedFetch,
  spyOnFetch,
} from '../testing/fake-fetch.js';
import {
  GEOCODER_FIXTURE_ADDRESSES,
  NO_MATCH_FIXTURE,
  STATEHOUSE_FIXTURE,
} from '../testing/geocoder-fixture-addresses.js';
import {
  GEOCODER_FIXTURE_DIRECTORY,
  loadRecordedGeocoderBody,
  loadRecordedLocationsBody,
  loadRecordedPointGeographiesBody,
} from '../testing/geocoder-fixtures.js';
import {
  buildGeocoderUrl,
  buildLocationsUrl,
  buildPointGeographiesUrl,
  geocodeAddress,
  locateAddress,
  lookUpDistrictGeographiesAtPoint,
} from './geocoder-client.js';
import {
  CENSUS_BENCHMARK_NAMES,
  CENSUS_DISTRICT_VINTAGE,
  CENSUS_GEOCODER_ENDPOINT,
  CENSUS_GEOCODER_FIXED_QUERY,
  CENSUS_LOCATIONS_ENDPOINT,
  CENSUS_POINT_GEOGRAPHIES_ENDPOINT,
  GEOCODER_BENCHMARKS,
  PRIMARY_GEOCODER_BENCHMARK,
} from './geocoder-constants.js';
import { locationsResponseSchema, type MatchedPoint } from './geocoder-response-schema.js';

const FIXED_NOW = Date.parse('2026-09-27T15:00:00Z');
const STATEHOUSE_URL =
  'https://geocoding.geo.census.gov/geocoder/geographies/onelineaddress?address=200+W+Washington+St%2C+Indianapolis%2C+IN+46204&benchmark=Public_AR_Current&vintage=Current_Current&layers=54%2C56%2C58&format=json';
/** What no error, message or context may ever contain for the Statehouse input. */
const ADDRESS_FRAGMENTS = ['washington', '46204', 'address=', 'onelineaddress?'] as const;

function addressOf(input: string): AddressInput {
  return unwrapOrThrow(parseAddressInput(input), (problem) => new Error(problem.reason));
}

function clientOver(steps: ReadonlyArray<FetchStep>) {
  const scripted = scriptedFetch(steps);
  const http = createHttpClient({ fetch: scripted.fetch, clock: instantClock(FIXED_NOW) });
  return { http, scripted };
}

async function rejectionOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('expected the promise to reject');
}

function expectAddressFree(error: unknown): void {
  const serialized = JSON.stringify({
    message: error instanceof Error ? error.message : String(error),
    context: error instanceof Error && 'context' in error ? error.context : null,
  }).toLowerCase();
  for (const fragment of ADDRESS_FRAGMENTS) {
    expect(serialized).not.toContain(fragment);
  }
}

describe('buildGeocoderUrl', () => {
  it('puts the address first, then the fixed parameters in order, form-encoded', () => {
    expect(buildGeocoderUrl(addressOf(STATEHOUSE_FIXTURE.input)).href).toBe(STATEHOUSE_URL);
  });

  it('builds the URL from the normalized address, so spacing never changes the request', () => {
    expect(
      buildGeocoderUrl(addressOf('  200 W  Washington St,   Indianapolis, IN 46204 ')).href,
    ).toBe(STATEHOUSE_URL);
  });

  it('targets the geographies/onelineaddress endpoint on the Census host', () => {
    const url = buildGeocoderUrl(addressOf(STATEHOUSE_FIXTURE.input));
    expect(`${url.origin}${url.pathname}`).toBe(CENSUS_GEOCODER_ENDPOINT);
    expect(url.hostname).toBe(KNOWN_HOSTS.censusGeocoder);
    expect([...url.searchParams.keys()]).toEqual([
      'address',
      'benchmark',
      'vintage',
      'layers',
      'format',
    ]);
  });
});

describe('the Census host policy geo relies on', () => {
  it('is 2 req/s, 10 s per attempt, one retry, no query strings or body previews in logs', () => {
    const policy = DEFAULT_HOST_POLICIES[KNOWN_HOSTS.censusGeocoder];
    expect(policy.rateLimit).toEqual({ tokensPerSecond: 2, burst: 2 });
    expect(policy.timeoutMs).toBe(10_000);
    expect(policy.retry.maxAttempts).toBe(2);
    expect(policy.logQueryString).toBe(false);
    expect(policy.captureBodyPreview).toBe(false);
  });
});

describe('geocodeAddress over the recorded fixtures', () => {
  const http = createHttpClient({
    fetch: replayFetch({ directory: GEOCODER_FIXTURE_DIRECTORY }),
    clock: instantClock(FIXED_NOW),
  });

  it.each(GEOCODER_FIXTURE_ADDRESSES)('geocodes $label through replayFetch', async (fixture) => {
    const response = await geocodeAddress(http, addressOf(fixture.input));
    const resolution = resolveDistricts(response);
    if (fixture.expected.outcome === 'no-match') {
      expect(resolution).toEqual({
        ok: false,
        error: { kind: 'no-match', benchmarksTried: ['current'] },
      });
      return;
    }
    expect(resolution.ok).toBe(true);
    if (resolution.ok) {
      const { censusGeoids, mapVintage, ...codes } = resolution.value.districts;
      expect(codes).toEqual(fixture.expected.codes);
      expect(censusGeoids).toEqual(fixture.expected.censusGeoids);
      expect(mapVintage).toEqual({
        congressNumber: 120,
        stateSenateMapYear: 2026,
        stateHouseMapYear: 2026,
      });
    }
  });
});

describe('geocodeAddress retries and failures', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('makes exactly one request for a no-match: a 200 with no matches is never retried', async () => {
    const noMatch = await loadRecordedGeocoderBody(NO_MATCH_FIXTURE.input);
    const { http, scripted } = clientOver([respondJson(noMatch), respondJson(noMatch)]);
    const response = await geocodeAddress(http, addressOf(NO_MATCH_FIXTURE.input));
    expect(response).toEqual({ addressMatches: [] });
    expect(scripted.callCount()).toBe(1);
  });

  it('retries a 503 once and returns the second answer', async () => {
    const statehouse = await loadRecordedGeocoderBody(STATEHOUSE_FIXTURE.input);
    const { http, scripted } = clientOver([
      respondText('Service Unavailable', 503, 'text/plain'),
      respondJson(statehouse),
    ]);
    const response = await geocodeAddress(http, addressOf(STATEHOUSE_FIXTURE.input));
    expect(response.addressMatches).toHaveLength(1);
    expect(scripted.callCount()).toBe(2);
    expect(scripted.requestedUrls()).toEqual([STATEHOUSE_URL, STATEHOUSE_URL]);
  });

  it('retries a network failure once', async () => {
    const statehouse = await loadRecordedGeocoderBody(STATEHOUSE_FIXTURE.input);
    const { http, scripted } = clientOver([failWithNetworkError(), respondJson(statehouse)]);
    await geocodeAddress(http, addressOf(STATEHOUSE_FIXTURE.input));
    expect(scripted.callCount()).toBe(2);
  });

  it('gives up after two 503s with both attempts and a query-free endpoint', async () => {
    const { http, scripted } = clientOver([
      respondText('Service Unavailable', 503, 'text/plain'),
      respondText('Service Unavailable', 503, 'text/plain'),
    ]);
    const error = await rejectionOf(geocodeAddress(http, addressOf(STATEHOUSE_FIXTURE.input)));
    expect(error).toBeInstanceOf(HttpRetryExhaustedError);
    if (error instanceof HttpRetryExhaustedError) {
      expect(error.attempts).toHaveLength(2);
      expect(error.endpoint).toBe(`GET ${CENSUS_GEOCODER_ENDPOINT}`);
      expect(error.endpoint).not.toContain('?');
    }
    expect(scripted.callCount()).toBe(2);
    expectAddressFree(error);
  });

  it('times a hung request out after 10 s per attempt, twice, then fails', async () => {
    vi.useFakeTimers({ now: FIXED_NOW });
    const { http, scripted } = clientOver([hangUntilAborted(), hangUntilAborted()]);
    let settled = false;
    const pending = rejectionOf(geocodeAddress(http, addressOf(STATEHOUSE_FIXTURE.input))).finally(
      () => {
        settled = true;
      },
    );
    await vi.advanceTimersByTimeAsync(9_999);
    expect(scripted.callCount()).toBe(1);
    expect(settled).toBe(false);
    // Advance in steps until the retry chain settles, however many microtask turns it takes to
    // schedule the second attempt's timer; bounded so a hang fails instead of spinning.
    const maximumSteps = 60;
    for (let step = 0; step < maximumSteps && !settled; step += 1) {
      await vi.advanceTimersByTimeAsync(1_000);
    }
    const error = await pending;
    expect(error).toBeInstanceOf(HttpRetryExhaustedError);
    if (error instanceof HttpRetryExhaustedError) {
      expect(error.attempts.map((attempt) => attempt.outcome)).toEqual([
        { kind: 'timeout', timeoutMs: 10_000 },
        { kind: 'timeout', timeoutMs: 10_000 },
      ]);
    }
    expect(scripted.callCount()).toBe(2);
    expect(Date.now() - FIXED_NOW).toBeGreaterThanOrEqual(20_000);
  });

  it('does not retry the Census validation 400, and withholds its body', async () => {
    const { http, scripted } = clientOver([
      respondJson(
        { errors: ['Address cannot be empty and cannot exceed 100 characters'], status: '400' },
        400,
      ),
    ]);
    const error = await rejectionOf(geocodeAddress(http, addressOf(STATEHOUSE_FIXTURE.input)));
    expect(error).toBeInstanceOf(HttpStatusError);
    if (error instanceof HttpStatusError) {
      expect(error.status).toBe(400);
      expect(error.message).not.toContain('Address cannot be empty');
    }
    expect(scripted.callCount()).toBe(1);
    expectAddressFree(error);
  });

  it('throws HttpMissError for an HTML 200 (an outage or bot-defence page), withholding the body', async () => {
    const { http, scripted } = clientOver([
      respondText(
        '<html><body>Request for 200 W Washington St rejected</body></html>',
        200,
        'text/html',
      ),
    ]);
    const error = await rejectionOf(geocodeAddress(http, addressOf(STATEHOUSE_FIXTURE.input)));
    expect(error).toBeInstanceOf(HttpMissError);
    if (error instanceof HttpMissError) {
      expect(error.miss.kind).toBe('unexpected-content');
    }
    expect(scripted.callCount()).toBe(1);
    expectAddressFree(error);
  });

  it('throws HttpMissError for a 404', async () => {
    const { http } = clientOver([respondText('Not Found', 404, 'text/plain')]);
    const error = await rejectionOf(geocodeAddress(http, addressOf(STATEHOUSE_FIXTURE.input)));
    expect(error).toBeInstanceOf(HttpMissError);
    expectAddressFree(error);
  });

  it('throws HttpSchemaMismatchError for a JSON envelope it does not recognize, without retrying', async () => {
    const { http, scripted } = clientOver([respondJson({ unexpected: true })]);
    const error = await rejectionOf(geocodeAddress(http, addressOf(STATEHOUSE_FIXTURE.input)));
    expect(error).toBeInstanceOf(HttpSchemaMismatchError);
    expect(scripted.callCount()).toBe(1);
    expectAddressFree(error);
  });

  it('never sends a request when the signal is already aborted', async () => {
    const { http, scripted } = clientOver([respondJson({})]);
    const controller = new AbortController();
    controller.abort();
    const error = await rejectionOf(
      geocodeAddress(http, addressOf(STATEHOUSE_FIXTURE.input), { signal: controller.signal }),
    );
    expect(error).toBeInstanceOf(HttpAbortedError);
    expect(scripted.callCount()).toBe(0);
  });

  it('aborts an in-flight request when the signal fires, without retrying', async () => {
    const { http, scripted } = clientOver([hangUntilAborted(), hangUntilAborted()]);
    const controller = new AbortController();
    const pending = rejectionOf(
      geocodeAddress(http, addressOf(STATEHOUSE_FIXTURE.input), { signal: controller.signal }),
    );
    await vi.waitFor(() => expect(scripted.callCount()).toBe(1));
    controller.abort();
    const error = await pending;
    expect(error).toBeInstanceOf(HttpAbortedError);
    expect(scripted.callCount()).toBe(1);
    expectAddressFree(error);
  });
});

/** R2 for the Statehouse (design §8.2), written out. */
const STATEHOUSE_LOCATIONS_URL =
  'https://geocoding.geo.census.gov/geocoder/locations/onelineaddress?address=200+W+Washington+St%2C+Indianapolis%2C+IN+46204&benchmark=Public_AR_Census2020&format=json';
/** R3 at the Statehouse's recorded 2020 point (design §8.2), written out. */
const STATEHOUSE_POINT_URL =
  'https://geocoding.geo.census.gov/geocoder/geographies/coordinates?x=-86.161791915136&y=39.767217599485&benchmark=Public_AR_Current&vintage=Current_Current&layers=54%2C56%2C58&format=json';
/** What no error, message or context may ever contain for the Statehouse's 2020 point. */
const POINT_FRAGMENTS = [
  '161791915136',
  '767217599485',
  '-86.16',
  '39.76',
  '?x=',
  '&y=',
  'coordinates?',
] as const;

/** The Statehouse's recorded 2020 point, parsed exactly as the cascade parses it. */
async function recordedStatehousePoint(): Promise<MatchedPoint> {
  const located = locationsResponseSchema.parse(
    await loadRecordedLocationsBody(STATEHOUSE_FIXTURE.input, 'census2020'),
  );
  const [match] = located.addressMatches;
  if (match === undefined) {
    throw new Error('the recorded Statehouse location has no match');
  }
  return match.point;
}

function expectFreeOf(error: unknown, fragments: ReadonlyArray<string>): void {
  const serialized = JSON.stringify({
    message: error instanceof Error ? error.message : String(error),
    context: error instanceof Error && 'context' in error ? error.context : null,
  }).toLowerCase();
  for (const fragment of fragments) {
    expect(serialized).not.toContain(fragment);
  }
}

describe('the benchmark vocabulary (M1-14 §3.1)', () => {
  it('cascades current then census2020 only: ACS and LUCA stay out deliberately (§3.7)', () => {
    expect(GEOCODER_BENCHMARKS).toEqual(['current', 'census2020']);
    expect(PRIMARY_GEOCODER_BENCHMARK).toBe('current');
    expect(CENSUS_BENCHMARK_NAMES).toEqual({
      current: 'Public_AR_Current',
      census2020: 'Public_AR_Census2020',
    });
  });

  it('reads districts from the Current vintage only, with M1-07 values in M1-07 order', () => {
    expect(CENSUS_DISTRICT_VINTAGE).toBe('Current_Current');
    expect(CENSUS_GEOCODER_FIXED_QUERY).toEqual([
      ['benchmark', 'Public_AR_Current'],
      ['vintage', 'Current_Current'],
      ['layers', '54,56,58'],
      ['format', 'json'],
    ]);
  });
});

describe('buildLocationsUrl', () => {
  it('puts the address first, then the benchmark name and the format, form-encoded (R2)', () => {
    expect(buildLocationsUrl(addressOf(STATEHOUSE_FIXTURE.input), 'census2020').href).toBe(
      STATEHOUSE_LOCATIONS_URL,
    );
  });

  it('builds from the normalized address, so spacing never changes the request', () => {
    expect(
      buildLocationsUrl(
        addressOf('  200 W  Washington St,   Indianapolis, IN 46204 '),
        'census2020',
      ).href,
    ).toBe(STATEHOUSE_LOCATIONS_URL);
  });

  it('targets locations/onelineaddress with no vintage or layers: it returns no geographies', () => {
    const url = buildLocationsUrl(addressOf(STATEHOUSE_FIXTURE.input), 'census2020');
    expect(`${url.origin}${url.pathname}`).toBe(CENSUS_LOCATIONS_ENDPOINT);
    expect(url.hostname).toBe(KNOWN_HOSTS.censusGeocoder);
    expect([...url.searchParams.keys()]).toEqual(['address', 'benchmark', 'format']);
  });

  it('names each benchmark by its Census name', () => {
    for (const benchmark of GEOCODER_BENCHMARKS) {
      const url = buildLocationsUrl(addressOf(STATEHOUSE_FIXTURE.input), benchmark);
      expect(url.searchParams.get('benchmark')).toBe(CENSUS_BENCHMARK_NAMES[benchmark]);
    }
  });
});

describe('buildPointGeographiesUrl', () => {
  it('puts x, then y, then the Current fixed query, in order (R3)', async () => {
    const url = buildPointGeographiesUrl(await recordedStatehousePoint());
    expect(url.href).toBe(STATEHOUSE_POINT_URL);
    expect(`${url.origin}${url.pathname}`).toBe(CENSUS_POINT_GEOGRAPHIES_ENDPOINT);
    expect([...url.searchParams.keys()]).toEqual([
      'x',
      'y',
      'benchmark',
      'vintage',
      'layers',
      'format',
    ]);
  });
});

describe('locateAddress and lookUpDistrictGeographiesAtPoint over the recorded fixtures', () => {
  function replayClient() {
    const spy = spyOnFetch(replayFetch({ directory: GEOCODER_FIXTURE_DIRECTORY }));
    return {
      http: createHttpClient({ fetch: spy.fetch, clock: instantClock(FIXED_NOW) }),
      spy,
    };
  }

  it('locates the Statehouse in the 2020 list in one request, by the exact recorded URL', async () => {
    const { http, spy } = replayClient();
    const located = await locateAddress(http, addressOf(STATEHOUSE_FIXTURE.input), 'census2020');
    expect(located.addressMatches).toHaveLength(1);
    expect(spy.requestedUrls()).toEqual([STATEHOUSE_LOCATIONS_URL]);
  });

  it('finds nothing for the invented address in the 2020 list, in one request', async () => {
    const { http, spy } = replayClient();
    const located = await locateAddress(http, addressOf(NO_MATCH_FIXTURE.input), 'census2020');
    expect(located).toEqual({ addressMatches: [] });
    expect(spy.callCount()).toBe(1);
  });

  it('reads the Current district layers at the 2020 point in one request', async () => {
    const { http, spy } = replayClient();
    const response = await lookUpDistrictGeographiesAtPoint(http, await recordedStatehousePoint());
    expect(Object.keys(response.geographies)).toHaveLength(3);
    expect(spy.requestedUrls()).toEqual([STATEHOUSE_POINT_URL]);
  });
});

describe('locateAddress and lookUpDistrictGeographiesAtPoint retries and failures', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('never retries a 2020 no-match: a 200 with no matches is data', async () => {
    const noMatch = await loadRecordedLocationsBody(NO_MATCH_FIXTURE.input, 'census2020');
    const { http, scripted } = clientOver([respondJson(noMatch), respondJson(noMatch)]);
    await locateAddress(http, addressOf(NO_MATCH_FIXTURE.input), 'census2020');
    expect(scripted.callCount()).toBe(1);
  });

  it('retries a 503 once for each new request', async () => {
    const location = await loadRecordedLocationsBody(STATEHOUSE_FIXTURE.input, 'census2020');
    const atPoint = await loadRecordedPointGeographiesBody(STATEHOUSE_FIXTURE.input, 'census2020');
    const { http, scripted } = clientOver([
      respondText('Service Unavailable', 503, 'text/plain'),
      respondJson(location),
      respondText('Service Unavailable', 503, 'text/plain'),
      respondJson(atPoint),
    ]);
    const located = await locateAddress(http, addressOf(STATEHOUSE_FIXTURE.input), 'census2020');
    const point = located.addressMatches[0]?.point;
    if (point === undefined) {
      throw new Error('expected a 2020 match');
    }
    await lookUpDistrictGeographiesAtPoint(http, point);
    expect(scripted.requestedUrls()).toEqual([
      STATEHOUSE_LOCATIONS_URL,
      STATEHOUSE_LOCATIONS_URL,
      STATEHOUSE_POINT_URL,
      STATEHOUSE_POINT_URL,
    ]);
  });

  it('gives up on the locations request after two 503s with a query-free, address-free error', async () => {
    const { http, scripted } = clientOver([
      respondText('Service Unavailable', 503, 'text/plain'),
      respondText('Service Unavailable', 503, 'text/plain'),
    ]);
    const error = await rejectionOf(
      locateAddress(http, addressOf(STATEHOUSE_FIXTURE.input), 'census2020'),
    );
    expect(error).toBeInstanceOf(HttpRetryExhaustedError);
    if (error instanceof HttpRetryExhaustedError) {
      expect(error.endpoint).toBe(`GET ${CENSUS_LOCATIONS_ENDPOINT}`);
    }
    expect(scripted.callCount()).toBe(2);
    expectAddressFree(error);
  });

  it('gives up on the coordinates request after two 503s with a query-free, point-free error', async () => {
    const point = await recordedStatehousePoint();
    const { http, scripted } = clientOver([
      respondText('Service Unavailable', 503, 'text/plain'),
      respondText('Service Unavailable', 503, 'text/plain'),
    ]);
    const error = await rejectionOf(lookUpDistrictGeographiesAtPoint(http, point));
    expect(error).toBeInstanceOf(HttpRetryExhaustedError);
    if (error instanceof HttpRetryExhaustedError) {
      expect(error.endpoint).toBe(`GET ${CENSUS_POINT_GEOGRAPHIES_ENDPOINT}`);
    }
    expect(scripted.callCount()).toBe(2);
    expectFreeOf(error, POINT_FRAGMENTS);
  });

  it('throws HttpStatusError once for a retired benchmark (HTTP 400), withholding the body', async () => {
    const { http, scripted } = clientOver([
      respondJson({ errors: ['Invalid benchmark in request'], status: '400' }, 400),
    ]);
    const error = await rejectionOf(
      locateAddress(http, addressOf(STATEHOUSE_FIXTURE.input), 'census2020'),
    );
    expect(error).toBeInstanceOf(HttpStatusError);
    if (error instanceof HttpStatusError) {
      expect(error.status).toBe(400);
      expect(error.message).not.toContain('Invalid benchmark');
    }
    expect(scripted.callCount()).toBe(1);
    expectAddressFree(error);
  });

  it('throws HttpMissError for an HTML 200 at the point, without the point', async () => {
    const { http } = clientOver([
      respondText('<html><body>x=-86.161791915136 blocked</body></html>', 200, 'text/html'),
    ]);
    const error = await rejectionOf(
      lookUpDistrictGeographiesAtPoint(http, await recordedStatehousePoint()),
    );
    expect(error).toBeInstanceOf(HttpMissError);
    expectFreeOf(error, POINT_FRAGMENTS);
  });

  it('throws HttpSchemaMismatchError for a coordinates envelope without geographies, without the point', async () => {
    const { http, scripted } = clientOver([respondJson({ result: {} })]);
    const error = await rejectionOf(
      lookUpDistrictGeographiesAtPoint(http, await recordedStatehousePoint()),
    );
    expect(error).toBeInstanceOf(HttpSchemaMismatchError);
    expect(scripted.callCount()).toBe(1);
    expectFreeOf(error, POINT_FRAGMENTS);
  });

  it('never sends either request when the signal is already aborted', async () => {
    const { http, scripted } = clientOver([respondJson({}), respondJson({})]);
    const controller = new AbortController();
    controller.abort();
    const located = await rejectionOf(
      locateAddress(http, addressOf(STATEHOUSE_FIXTURE.input), 'census2020', {
        signal: controller.signal,
      }),
    );
    const atPoint = await rejectionOf(
      lookUpDistrictGeographiesAtPoint(http, await recordedStatehousePoint(), {
        signal: controller.signal,
      }),
    );
    expect(located).toBeInstanceOf(HttpAbortedError);
    expect(atPoint).toBeInstanceOf(HttpAbortedError);
    expect(scripted.callCount()).toBe(0);
  });
});
