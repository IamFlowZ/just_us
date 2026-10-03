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
} from '../testing/fake-fetch.js';
import {
  GEOCODER_FIXTURE_ADDRESSES,
  NO_MATCH_FIXTURE,
  STATEHOUSE_FIXTURE,
} from '../testing/geocoder-fixture-addresses.js';
import {
  GEOCODER_FIXTURE_DIRECTORY,
  loadRecordedGeocoderBody,
} from '../testing/geocoder-fixtures.js';
import { buildGeocoderUrl, geocodeAddress } from './geocoder-client.js';
import { CENSUS_GEOCODER_ENDPOINT } from './geocoder-constants.js';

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
