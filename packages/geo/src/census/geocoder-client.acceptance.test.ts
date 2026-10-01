/**
 * Acceptance tests for `geocodeAddress`, derived from the card's AC5 ("unit tests use recorded
 * geocoder fixtures") and the attack list's adversarial-response and retry/timeout requirements.
 * Independent of the implementer's own geocoder-client.test.ts: this file goes through the real
 * `createHttpClient` for every case, including the ones the implementer's own attack list names
 * explicitly (a 200 body that is HTML, a 5xx then 200, a timeout).
 */
import {
  BODY_PREVIEW_WITHHELD,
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
import { parseAddressInput } from '../address-input.js';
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
  RESOLVED_GEOCODER_FIXTURES,
  STATEHOUSE_FIXTURE,
} from '../testing/geocoder-fixture-addresses.js';
import {
  GEOCODER_FIXTURE_DIRECTORY,
  loadRecordedGeocoderBody,
} from '../testing/geocoder-fixtures.js';
import { buildGeocoderUrl, geocodeAddress } from './geocoder-client.js';

const FIXED_NOW = Date.parse('2026-09-27T15:00:00Z');
const CENSUS_POLICY = DEFAULT_HOST_POLICIES[KNOWN_HOSTS.censusGeocoder];

function addressOf(input: string) {
  return unwrapOrThrow(parseAddressInput(input), (problem) => new Error(problem.reason));
}

function clientOver(
  steps: ReadonlyArray<FetchStep>,
  options: { readonly random?: () => number } = {},
) {
  const scripted = scriptedFetch(steps);
  const http = createHttpClient({
    fetch: scripted.fetch,
    clock: instantClock(FIXED_NOW),
    random: options.random,
  });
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

afterEach(() => {
  vi.useRealTimers();
});

describe('geocodeAddress (AC5: recorded fixtures through the real HTTP client)', () => {
  it.each(RESOLVED_GEOCODER_FIXTURES)(
    '$label resolves via a scripted fetch of the recorded body',
    async (fixture) => {
      const body = await loadRecordedGeocoderBody(fixture.input);
      const { http, scripted } = clientOver([respondJson(body)]);
      const response = await geocodeAddress(http, addressOf(fixture.input));
      expect(scripted.callCount()).toBe(1);
      const resolved = resolveDistricts(response);
      expect(resolved.ok).toBe(true);
      if (resolved.ok) {
        expect(resolved.value.districts.congressional).toBe(fixture.expected.codes.congressional);
      }
    },
  );

  it.each(RESOLVED_GEOCODER_FIXTURES)(
    '$label: buildGeocoderUrl names exactly the file replayFetch serves (proves the URL construction, not just the body)',
    async (fixture) => {
      const http = createHttpClient({
        fetch: replayFetch({ directory: GEOCODER_FIXTURE_DIRECTORY }),
        clock: instantClock(FIXED_NOW),
      });
      // Throws HttpFixtureMissingError if buildGeocoderUrl's parameter order or encoding ever
      // drifts from what was recorded, which is the point: replay only succeeds for the exact URL.
      const response = await geocodeAddress(http, addressOf(fixture.input));
      expect(response.addressMatches.length).toBeGreaterThan(0);
    },
  );

  it('buildGeocoderUrl puts address first, then benchmark, vintage, layers (comma-encoded), format', () => {
    const url = buildGeocoderUrl(addressOf(STATEHOUSE_FIXTURE.input));
    expect(url.href).toBe(
      'https://geocoding.geo.census.gov/geocoder/geographies/onelineaddress?address=200+W+Washington+St%2C+Indianapolis%2C+IN+46204&benchmark=Public_AR_Current&vintage=Current_Current&layers=54%2C56%2C58&format=json',
    );
  });

  it('the no-match fixture geocodes to an empty addressMatches array in exactly one call', async () => {
    const body = await loadRecordedGeocoderBody(NO_MATCH_FIXTURE.input);
    const { http, scripted } = clientOver([respondJson(body)]);
    const response = await geocodeAddress(http, addressOf(NO_MATCH_FIXTURE.input));
    expect(response.addressMatches).toEqual([]);
    expect(scripted.callCount()).toBe(1);
  });
});

describe('geocodeAddress (adversarial responses)', () => {
  it('a 200 body that is HTML (an outage or bot-defence page) is a miss, not a JSON parse crash', async () => {
    const { http, scripted } = clientOver([
      respondText(
        '<!DOCTYPE html><html><body>blocked</body></html>',
        200,
        'text/html; charset=utf-8',
      ),
    ]);
    const rejection = await rejectionOf(geocodeAddress(http, addressOf(STATEHOUSE_FIXTURE.input)));
    expect(rejection).toBeInstanceOf(HttpMissError);
    expect((rejection as HttpMissError).miss.kind).toBe('unexpected-content');
    // Census host policy: no body previews, since the geocoder echoes the address in its JSON.
    expect((rejection as { miss: { bodyPreview: string } }).miss.bodyPreview).toBe(
      BODY_PREVIEW_WITHHELD,
    );
    expect(scripted.callCount()).toBe(1);
  });

  it('a 200 body that is HTML but declares an XML content-type is still caught as unexpected-content', async () => {
    const { http } = clientOver([respondText('<html>nope</html>', 200, 'application/xml')]);
    const rejection = await rejectionOf(geocodeAddress(http, addressOf(STATEHOUSE_FIXTURE.input)));
    expect(rejection).toBeInstanceOf(HttpMissError);
  });

  it('a 200 body that is not JSON at all (garbage) is unexpected-content, not an uncaught SyntaxError', async () => {
    const { http } = clientOver([respondText('not json{{{', 200, 'application/json')]);
    const rejection = await rejectionOf(geocodeAddress(http, addressOf(STATEHOUSE_FIXTURE.input)));
    expect(rejection).toBeInstanceOf(HttpMissError);
    expect((rejection as HttpMissError).miss.kind).toBe('unexpected-content');
  });

  it('a schema mismatch (well-formed JSON missing "result") throws HttpSchemaMismatchError with no body preview', async () => {
    const { http } = clientOver([respondJson({ notResult: true })]);
    const rejection = await rejectionOf(geocodeAddress(http, addressOf(STATEHOUSE_FIXTURE.input)));
    expect(rejection).toBeInstanceOf(HttpSchemaMismatchError);
    expect((rejection as HttpSchemaMismatchError).issueCount).toBeGreaterThan(0);
    // HttpSchemaMismatchError never carries raw input values; only issue paths and codes.
    expect(JSON.stringify(rejection)).not.toContain('notResult');
  });

  it('a schema mismatch where addressMatches is not an array is also caught, not a runtime crash', async () => {
    const { http } = clientOver([respondJson({ result: { addressMatches: 'nope' } })]);
    const rejection = await rejectionOf(geocodeAddress(http, addressOf(STATEHOUSE_FIXTURE.input)));
    expect(rejection).toBeInstanceOf(HttpSchemaMismatchError);
  });

  it('a match missing "geographies" fails the schema rather than reaching resolveDistricts with undefined', async () => {
    const { http } = clientOver([
      respondJson({ result: { addressMatches: [{ matchedAddress: 'X, IN' }] } }),
    ]);
    const rejection = await rejectionOf(geocodeAddress(http, addressOf(STATEHOUSE_FIXTURE.input)));
    expect(rejection).toBeInstanceOf(HttpSchemaMismatchError);
  });

  it('a 5xx then 200 succeeds after exactly one retry (the fake/instant clock never really sleeps)', async () => {
    const body = await loadRecordedGeocoderBody(STATEHOUSE_FIXTURE.input);
    const { http, scripted } = clientOver([
      respondText('Service Unavailable', 503, 'text/plain'),
      respondJson(body),
    ]);
    const response = await geocodeAddress(http, addressOf(STATEHOUSE_FIXTURE.input));
    expect(scripted.callCount()).toBe(2);
    expect(response.addressMatches).toHaveLength(1);
  });

  it('503 on every attempt exhausts retries (maxAttempts=2 for the Census host) and reports both attempts', async () => {
    const { http, scripted } = clientOver([
      respondText('Service Unavailable', 503, 'text/plain'),
      respondText('Service Unavailable', 503, 'text/plain'),
    ]);
    const rejection = await rejectionOf(geocodeAddress(http, addressOf(STATEHOUSE_FIXTURE.input)));
    expect(rejection).toBeInstanceOf(HttpRetryExhaustedError);
    expect((rejection as HttpRetryExhaustedError).attempts).toHaveLength(
      CENSUS_POLICY.retry.maxAttempts,
    );
    expect(scripted.callCount()).toBe(CENSUS_POLICY.retry.maxAttempts);
    // Never a query string in the endpoint (the address must not appear in the error).
    expect((rejection as HttpRetryExhaustedError).endpoint).not.toContain('?');
  });

  it("a non-retryable 4xx (matching Census's own validation error) throws HttpStatusError after one call, never retried", async () => {
    const { http, scripted } = clientOver([
      respondJson({ error: 'Address cannot be empty and cannot exceed 100 characters' }, 400),
    ]);
    const rejection = await rejectionOf(geocodeAddress(http, addressOf(STATEHOUSE_FIXTURE.input)));
    expect(rejection).toBeInstanceOf(HttpStatusError);
    expect((rejection as HttpStatusError).status).toBe(400);
    expect((rejection as HttpStatusError).bodyPreview).toBe(BODY_PREVIEW_WITHHELD);
    expect(scripted.callCount()).toBe(1);
  });

  it('a network failure on every attempt exhausts retries, and the error message never contains the address', async () => {
    const { http } = clientOver([failWithNetworkError(), failWithNetworkError()]);
    const rejection = await rejectionOf(geocodeAddress(http, addressOf(STATEHOUSE_FIXTURE.input)));
    expect(rejection).toBeInstanceOf(HttpRetryExhaustedError);
    expect(JSON.stringify(rejection).toLowerCase()).not.toMatch(/washington|46204/);
  });

  it('a caller abort (Ctrl-C) during the request throws HttpAbortedError, not a hang or a generic error', async () => {
    const { http } = clientOver([hangUntilAborted()]);
    const controller = new AbortController();
    const promise = geocodeAddress(http, addressOf(STATEHOUSE_FIXTURE.input), {
      signal: controller.signal,
    });
    controller.abort(new Error('user pressed Ctrl-C'));
    const rejection = await rejectionOf(promise);
    expect(rejection).toBeInstanceOf(HttpAbortedError);
  });

  it('a timeout on every attempt exhausts retries as HttpRetryExhaustedError (Census: 10s x 2 attempts)', async () => {
    vi.useFakeTimers();
    const { http, scripted } = clientOver([hangUntilAborted(), hangUntilAborted()], {
      random: () => 0,
    });
    const rejectionPromise = rejectionOf(geocodeAddress(http, addressOf(STATEHOUSE_FIXTURE.input)));
    // Advance past each attempt's timeout; the (jittered-to-zero) backoff sleep between attempts is
    // instant on the injected clock and needs no separate advance.
    for (let attempt = 0; attempt < CENSUS_POLICY.retry.maxAttempts; attempt += 1) {
      await vi.advanceTimersByTimeAsync(CENSUS_POLICY.timeoutMs);
    }
    const rejection = await rejectionPromise;
    expect(rejection).toBeInstanceOf(HttpRetryExhaustedError);
    const attempts = (rejection as HttpRetryExhaustedError).attempts;
    expect(attempts).toHaveLength(CENSUS_POLICY.retry.maxAttempts);
    expect(attempts.every((attempt) => attempt.outcome.kind === 'timeout')).toBe(true);
    expect(scripted.callCount()).toBe(CENSUS_POLICY.retry.maxAttempts);
  });
});

describe('the "no match" outcome is data, not an error, and is never retried', () => {
  it('a 200 with addressMatches: [] makes exactly one HTTP call', async () => {
    const body = await loadRecordedGeocoderBody(NO_MATCH_FIXTURE.input);
    const { http, scripted } = clientOver([respondJson(body)]);
    await geocodeAddress(http, addressOf(NO_MATCH_FIXTURE.input));
    expect(scripted.callCount()).toBe(1);
  });
});

describe('recorded fixtures set for AC5', () => {
  it('every entry in GEOCODER_FIXTURE_ADDRESSES has a recorded file this suite can load', async () => {
    for (const fixture of GEOCODER_FIXTURE_ADDRESSES) {
      await expect(loadRecordedGeocoderBody(fixture.input)).resolves.toBeDefined();
    }
  });
});
