import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { createLogger } from '../logging/create-logger.js';
import { KNOWN_HOSTS, perSecond } from './host-policy.js';
import { createHttpClient, type HttpClientOptions } from './http-client.js';
import { HttpAbortedError, HttpRetryExhaustedError, HttpStatusError } from './http-errors.js';
import {
  type FetchStep,
  fulfilledValue,
  HANG_UNTIL_ABORTED,
  logCapture,
  missOf,
  rejectionOf,
  rejectWith,
  respond,
  respondJson,
  scriptedFetch,
  settle,
  sleepRecordingClock,
  stalledBody,
  successOf,
  terminatedBody,
} from './testing/fake-http.js';
import {
  CONGRESS_MEMBER_LIST_JSON,
  CONGRESS_OVER_RATE_LIMIT_JSON,
  OPENSTATES_MISSING_KEY_JSON,
  STATEHOUSE_ADDRESS,
} from './testing/research-samples.js';

const START = Date.parse('2026-09-27T12:00:00.000Z');
const CONGRESS_MEMBERS_URL = new URL(
  'https://api.congress.gov/v3/member/congress/119/IN?currentMember=true&format=json',
);
const CONGRESS_ENDPOINT =
  'GET https://api.congress.gov/v3/member/congress/119/IN?currentMember=true&format=json';

function censusUrl(): URL {
  const url = new URL('https://geocoding.geo.census.gov/geocoder/geographies/onelineaddress');
  url.searchParams.set('address', STATEHOUSE_ADDRESS);
  url.searchParams.set('benchmark', 'Public_AR_Current');
  url.searchParams.set('format', 'json');
  return url;
}

const memberListSchema = z.object({
  members: z.array(z.object({ bioguideId: z.string(), name: z.string() })),
  pagination: z.object({ count: z.number() }),
});

function createTestClient(
  steps: readonly FetchStep[],
  options: Omit<HttpClientOptions, 'fetch' | 'clock'> = {},
) {
  const fake = scriptedFetch(steps);
  const recording = sleepRecordingClock();
  const client = createHttpClient({
    random: () => 1,
    ...options,
    fetch: fake.fetch,
    clock: recording.clock,
  });
  return { client, calls: fake.calls, sleeps: recording.sleeps };
}

const serviceUnavailable = (): FetchStep => respond(503, 'Service Unavailable');

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(START);
});

afterEach(() => {
  vi.useRealTimers();
});

describe('429 with Retry-After (AC)', () => {
  it('sleeps exactly the Retry-After seconds once, then succeeds on attempt 2', async () => {
    const { client, calls, sleeps } = createTestClient([
      respond(429, CONGRESS_OVER_RATE_LIMIT_JSON, {
        'retry-after': '7',
        'content-type': 'application/json',
      }),
      respondJson(CONGRESS_MEMBER_LIST_JSON),
    ]);
    const settled = settle(client.getJson(CONGRESS_MEMBERS_URL, memberListSchema));
    await vi.runAllTimersAsync();
    const success = successOf(fulfilledValue(await settled));
    expect(sleeps).toEqual([7_000]);
    expect(success.meta.attempts).toBe(2);
    expect(success.meta.totalDurationMs).toBe(7_000);
    expect(calls.map((call) => call.at - START)).toEqual([0, 7_000]);
  });

  it('honours an HTTP-date Retry-After, and a date in the past means retry now', async () => {
    const future = createTestClient([
      respond(429, CONGRESS_OVER_RATE_LIMIT_JSON, {
        'retry-after': new Date(START + 45_000).toUTCString(),
      }),
      respondJson(CONGRESS_MEMBER_LIST_JSON),
    ]);
    const settledFuture = settle(future.client.getJson(CONGRESS_MEMBERS_URL, memberListSchema));
    await vi.runAllTimersAsync();
    expect(successOf(fulfilledValue(await settledFuture)).meta.attempts).toBe(2);
    expect(future.sleeps).toEqual([45_000]);

    const past = createTestClient([
      respond(429, CONGRESS_OVER_RATE_LIMIT_JSON, {
        'retry-after': new Date(Date.now() - 60_000).toUTCString(),
      }),
      respondJson(CONGRESS_MEMBER_LIST_JSON),
    ]);
    const settledPast = settle(past.client.getJson(CONGRESS_MEMBERS_URL, memberListSchema));
    await vi.runAllTimersAsync();
    expect(successOf(fulfilledValue(await settledPast)).meta.attempts).toBe(2);
    expect(past.sleeps).toEqual([0]);
  });

  it('gives up at once when Retry-After exceeds the 120 s cap', async () => {
    const { client, calls, sleeps } = createTestClient([
      respond(429, CONGRESS_OVER_RATE_LIMIT_JSON, { 'retry-after': '3600' }),
    ]);
    const settled = settle(client.getJson(CONGRESS_MEMBERS_URL, memberListSchema));
    await vi.runAllTimersAsync();
    const error = rejectionOf(await settled);
    expect(error).toBeInstanceOf(HttpRetryExhaustedError);
    expect(error).toMatchObject({
      reason: 'retry-after-exceeds-cap',
      attempts: [
        {
          attempt: 1,
          outcome: { kind: 'status', status: 429, retryAfterMs: 3_600_000 },
          delayBeforeNextMs: null,
        },
      ],
    });
    expect(calls).toHaveLength(1);
    expect(sleeps).toEqual([]);
  });

  it('pauses the whole host so a concurrent caller also waits out the pushback', async () => {
    const { client, calls } = createTestClient([
      respond(429, CONGRESS_OVER_RATE_LIMIT_JSON, { 'retry-after': '10' }),
      respondJson(CONGRESS_MEMBER_LIST_JSON),
      respondJson(CONGRESS_MEMBER_LIST_JSON),
    ]);
    const first = settle(client.getJson(CONGRESS_MEMBERS_URL, memberListSchema));
    await vi.advanceTimersByTimeAsync(100);
    const second = settle(client.getJson(CONGRESS_MEMBERS_URL, memberListSchema));
    await vi.runAllTimersAsync();
    successOf(fulfilledValue(await first));
    successOf(fulfilledValue(await second));
    // Without the pause the second request would have gone out at 100 ms, straight into the 429.
    expect(calls.map((call) => call.at - START)).toEqual([0, 10_000, 10_000]);
  });

  it('releases the callers held by the pushback at the host spacing, not all at once', async () => {
    const { client, calls } = createTestClient(
      [
        respond(429, CONGRESS_OVER_RATE_LIMIT_JSON, { 'retry-after': '10' }),
        respondJson(CONGRESS_MEMBER_LIST_JSON),
        respondJson(CONGRESS_MEMBER_LIST_JSON),
        respondJson(CONGRESS_MEMBER_LIST_JSON),
      ],
      { hosts: { [KNOWN_HOSTS.congressGov]: { rateLimit: perSecond(10, 1) } } },
    );
    const first = settle(client.getJson(CONGRESS_MEMBERS_URL, memberListSchema));
    await vi.advanceTimersByTimeAsync(1);
    const queued = [
      settle(client.getJson(CONGRESS_MEMBERS_URL, memberListSchema)),
      settle(client.getJson(CONGRESS_MEMBERS_URL, memberListSchema)),
    ];
    await vi.runAllTimersAsync();
    for (const settled of [first, ...queued]) {
      successOf(fulfilledValue(await settled));
    }
    // Burst 1 at 10/s: one request when the 10 s pause ends, then one every 100 ms (the retry of
    // the 429 queues behind the two that were already waiting).
    expect(calls.map((call) => call.at - START)).toEqual([0, 10_000, 10_100, 10_200]);
  });
});

describe('5xx backoff with full-jitter bounds (AC)', () => {
  it.each([
    [0, [0, 0, 0]],
    [0.5, [500, 1_000, 2_000]],
    [1, [1_000, 2_000, 4_000]],
  ] as const)('random() = %s sleeps %j before succeeding on attempt 4', async (random, delays) => {
    const { client, sleeps, calls } = createTestClient(
      [
        serviceUnavailable(),
        serviceUnavailable(),
        serviceUnavailable(),
        respondJson(CONGRESS_MEMBER_LIST_JSON),
      ],
      { random: () => random },
    );
    const settled = settle(client.getJson(CONGRESS_MEMBERS_URL, memberListSchema));
    await vi.runAllTimersAsync();
    expect(successOf(fulfilledValue(await settled)).meta.attempts).toBe(4);
    expect(sleeps).toEqual(delays);
    expect(calls).toHaveLength(4);
  });

  it('records the same delays in the attempt history on a forced 4th failure', async () => {
    const { client } = createTestClient([
      serviceUnavailable(),
      serviceUnavailable(),
      respond(502, 'Bad Gateway'),
      respond(504, 'Gateway Timeout'),
    ]);
    const settled = settle(client.getJson(CONGRESS_MEMBERS_URL, memberListSchema));
    await vi.runAllTimersAsync();
    const error = rejectionOf(await settled);
    if (!(error instanceof HttpRetryExhaustedError)) {
      throw error;
    }
    expect(error.attempts.map((attempt) => attempt.delayBeforeNextMs)).toEqual([
      1_000,
      2_000,
      4_000,
      null,
    ]);
    expect(error.attempts.map((attempt) => attempt.outcome)).toEqual([
      { kind: 'status', status: 503, retryAfterMs: null },
      { kind: 'status', status: 503, retryAfterMs: null },
      { kind: 'status', status: 502, retryAfterMs: null },
      { kind: 'status', status: 504, retryAfterMs: null },
    ]);
  });

  it('honours a 503 Retry-After (GovInfo while it generates a package)', async () => {
    const { client, sleeps } = createTestClient([
      respond(503, 'Service Unavailable', { 'retry-after': '30' }),
      respond(200, '<html><body>BILLS-119hr1ih</body></html>', { 'content-type': 'text/html' }),
    ]);
    const settled = settle(
      client.getText(new URL('https://api.govinfo.gov/packages/BILLS-119hr1ih/htm')),
    );
    await vi.runAllTimersAsync();
    expect(successOf(fulfilledValue(await settled)).value).toContain('BILLS-119hr1ih');
    expect(sleeps).toEqual([30_000]);
  });
});

describe('network error retry (AC)', () => {
  it('retries TypeError("fetch failed") with and without cause.code and logs each attempt', async () => {
    const logs = logCapture();
    const { client, calls } = createTestClient(
      [
        rejectWith(
          new TypeError('fetch failed', {
            cause: Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' }),
          }),
        ),
        rejectWith(new TypeError('fetch failed', { cause: new Error('bad port') })),
        respondJson(CONGRESS_MEMBER_LIST_JSON),
      ],
      { logger: createLogger({ destination: logs.destination, level: 'warn' }) },
    );
    const settled = settle(client.getJson(CONGRESS_MEMBERS_URL, memberListSchema));
    await vi.runAllTimersAsync();
    expect(successOf(fulfilledValue(await settled)).meta.attempts).toBe(3);
    expect(calls).toHaveLength(3);
    const warnings = logs.records();
    expect(warnings.map((record) => record.outcome)).toEqual([
      {
        kind: 'network',
        errorName: 'TypeError',
        errorCode: 'ECONNRESET',
        message: 'fetch failed: read ECONNRESET',
      },
      {
        kind: 'network',
        errorName: 'TypeError',
        errorCode: null,
        message: 'fetch failed: bad port',
      },
    ]);
    expect(warnings.map((record) => record.delayMs)).toEqual([1_000, 2_000]);
  });

  it('retries a body that fails mid-download (undici "terminated")', async () => {
    const { client } = createTestClient([
      respond(200, terminatedBody(), { 'content-type': 'application/json' }),
      respondJson(CONGRESS_MEMBER_LIST_JSON),
    ]);
    const settled = settle(client.getJson(CONGRESS_MEMBERS_URL, memberListSchema));
    await vi.runAllTimersAsync();
    expect(successOf(fulfilledValue(await settled)).meta.attempts).toBe(2);
  });

  it('exhausts with network outcomes and keeps the last error as the cause', async () => {
    const lastFailure = new TypeError('fetch failed', {
      cause: Object.assign(new Error('getaddrinfo ENOTFOUND api.congress.gov'), {
        code: 'ENOTFOUND',
      }),
    });
    const { client } = createTestClient(
      [rejectWith(new TypeError('fetch failed')), rejectWith(lastFailure)],
      {
        hosts: {
          'api.congress.gov': {
            retry: {
              maxAttempts: 2,
              baseDelayMs: 1_000,
              maxDelayMs: 30_000,
              maxRetryAfterMs: 120_000,
            },
          },
        },
      },
    );
    const settled = settle(client.getJson(CONGRESS_MEMBERS_URL, memberListSchema));
    await vi.runAllTimersAsync();
    const error = rejectionOf(await settled);
    expect(error).toBeInstanceOf(HttpRetryExhaustedError);
    expect(error).toMatchObject({
      cause: lastFailure,
      attempts: [
        { outcome: { kind: 'network', errorCode: null } },
        { outcome: { kind: 'network', errorCode: 'ENOTFOUND' } },
      ],
    });
  });

  it('scrubs a street address out of a network error message in the attempt history', async () => {
    const { client } = createTestClient(
      [
        rejectWith(
          new TypeError('fetch failed', { cause: new Error(`bad input ${STATEHOUSE_ADDRESS}`) }),
        ),
      ],
      {
        hosts: {
          'geocoding.geo.census.gov': {
            retry: {
              maxAttempts: 1,
              baseDelayMs: 1_000,
              maxDelayMs: 30_000,
              maxRetryAfterMs: 120_000,
            },
          },
        },
      },
    );
    const settled = settle(client.getJson(censusUrl(), z.unknown()));
    await vi.runAllTimersAsync();
    const error = rejectionOf(await settled);
    expect(error).toMatchObject({
      attempts: [
        { outcome: { kind: 'network', message: 'fetch failed: bad input [redacted-address]' } },
      ],
    });
    expect(error instanceof Error ? error.message : '').not.toContain('Washington');
  });

  it('rethrows anything that is not a transport failure, without retrying', async () => {
    const bug = new RangeError('a bug in a fetch decorator');
    const { client, calls } = createTestClient([rejectWith(bug)]);
    const settled = settle(client.getJson(CONGRESS_MEMBERS_URL, memberListSchema));
    await vi.runAllTimersAsync();
    expect(rejectionOf(await settled)).toBe(bug);
    expect(calls).toHaveLength(1);
  });
});

describe('non-retryable 4xx (AC)', () => {
  it.each([
    [400, '{"error":"per_page must be <= 20"}'],
    [401, '{"detail":"Invalid API Key."}'],
    [403, OPENSTATES_MISSING_KEY_JSON],
    [422, '{"detail":"include is invalid"}'],
  ] as const)('%i throws HttpStatusError after one attempt with no sleep', async (status, body) => {
    const { client, calls, sleeps } = createTestClient([
      respond(status, body, { 'content-type': 'application/json' }),
    ]);
    const settled = settle(
      client.getJson(new URL('https://v3.openstates.org/jurisdictions'), z.unknown()),
    );
    await vi.runAllTimersAsync();
    const error = rejectionOf(await settled);
    expect(error).toBeInstanceOf(HttpStatusError);
    expect(error).toMatchObject({
      code: 'HTTP_STATUS',
      status,
      endpoint: 'GET https://v3.openstates.org/jurisdictions',
      bodyPreview: body,
      headers: { 'content-type': 'application/json' },
    });
    expect(calls).toHaveLength(1);
    expect(sleeps).toEqual([]);
  });

  it('turns 404 into a not-found miss instead of throwing', async () => {
    const { client, calls } = createTestClient([respond(404, 'Not Found')]);
    const settled = settle(
      client.getXml(new URL('https://clerk.house.gov/evs/2026/roll999.xml'), z.unknown()),
    );
    await vi.runAllTimersAsync();
    expect(missOf(fulfilledValue(await settled))).toMatchObject({
      kind: 'not-found',
      reason: 'status',
      location: null,
      meta: { status: 404, attempts: 1 },
    });
    expect(calls).toHaveLength(1);
  });
});

describe('timeout abort (AC)', () => {
  it('aborts each hung attempt at timeoutMs and exhausts with timeout outcomes', async () => {
    const { client, calls } = createTestClient([HANG_UNTIL_ABORTED, HANG_UNTIL_ABORTED]);
    let settledValue: unknown = 'pending';
    const settled = settle(
      client.getJson(CONGRESS_MEMBERS_URL, memberListSchema, { timeoutMs: 5_000, maxAttempts: 2 }),
    ).then((value) => {
      settledValue = value;
      return value;
    });
    await vi.advanceTimersByTimeAsync(4_999);
    expect(calls).toHaveLength(1);
    expect(settledValue).toBe('pending');
    await vi.advanceTimersByTimeAsync(1);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(calls).toHaveLength(2);
    expect(calls[1]?.at).toBe(START + 6_000);
    await vi.advanceTimersByTimeAsync(4_999);
    expect(settledValue).toBe('pending');
    await vi.advanceTimersByTimeAsync(1);
    const error = rejectionOf(await settled);
    expect(error).toBeInstanceOf(HttpRetryExhaustedError);
    expect(error).toMatchObject({
      reason: 'max-attempts',
      attempts: [
        {
          attempt: 1,
          durationMs: 5_000,
          outcome: { kind: 'timeout', timeoutMs: 5_000 },
          delayBeforeNextMs: 1_000,
        },
        {
          attempt: 2,
          durationMs: 5_000,
          outcome: { kind: 'timeout', timeoutMs: 5_000 },
          delayBeforeNextMs: null,
        },
      ],
    });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('times out a body that stalls after the headers arrived', async () => {
    const { client } = createTestClient([
      respond(200, stalledBody(), { 'content-type': 'application/json' }),
    ]);
    const settled = settle(
      client.getJson(CONGRESS_MEMBERS_URL, memberListSchema, { timeoutMs: 2_000, maxAttempts: 1 }),
    );
    await vi.advanceTimersByTimeAsync(2_000);
    expect(rejectionOf(await settled)).toMatchObject({
      reason: 'max-attempts',
      attempts: [{ outcome: { kind: 'timeout', timeoutMs: 2_000 } }],
    });
  });

  it('uses the host policy timeout by default (Census: 10 s)', async () => {
    const { client } = createTestClient([HANG_UNTIL_ABORTED, HANG_UNTIL_ABORTED]);
    const settled = settle(client.getJson(censusUrl(), z.unknown()));
    await vi.runAllTimersAsync();
    expect(rejectionOf(await settled)).toMatchObject({
      attempts: [
        { outcome: { kind: 'timeout', timeoutMs: 10_000 } },
        { outcome: { kind: 'timeout', timeoutMs: 10_000 } },
      ],
    });
  });
});

describe('caller cancellation', () => {
  it('throws HttpAbortedError when the signal fires during a backoff sleep', async () => {
    const controller = new AbortController();
    const { client, calls } = createTestClient([serviceUnavailable(), respondJson('{}')]);
    const settled = settle(
      client.getJson(CONGRESS_MEMBERS_URL, z.unknown(), { signal: controller.signal }),
    );
    await vi.advanceTimersByTimeAsync(100);
    controller.abort(new Error('SIGINT'));
    await vi.runAllTimersAsync();
    const error = rejectionOf(await settled);
    expect(error).toBeInstanceOf(HttpAbortedError);
    expect(error).toMatchObject({ code: 'HTTP_ABORTED', endpoint: CONGRESS_ENDPOINT });
    expect(calls).toHaveLength(1);
  });

  it('throws HttpAbortedError when the signal fires mid-request, without retrying', async () => {
    const controller = new AbortController();
    const { client, calls } = createTestClient([HANG_UNTIL_ABORTED, respondJson('{}')]);
    const settled = settle(
      client.getJson(CONGRESS_MEMBERS_URL, z.unknown(), { signal: controller.signal }),
    );
    await vi.advanceTimersByTimeAsync(1_000);
    controller.abort();
    await vi.runAllTimersAsync();
    expect(rejectionOf(await settled)).toBeInstanceOf(HttpAbortedError);
    expect(calls).toHaveLength(1);
  });

  it('never calls fetch when the signal is already aborted', async () => {
    const controller = new AbortController();
    controller.abort();
    const { client, calls } = createTestClient([respondJson('{}')]);
    const settled = settle(
      client.getJson(CONGRESS_MEMBERS_URL, z.unknown(), { signal: controller.signal }),
    );
    await vi.runAllTimersAsync();
    expect(rejectionOf(await settled)).toBeInstanceOf(HttpAbortedError);
    expect(calls).toHaveLength(0);
  });
});

describe('max-attempts exhaustion carries the attempt history (AC)', () => {
  it('503×4 → HttpRetryExhaustedError with every attempt, endpoint with query (Congress.gov)', async () => {
    const { client } = createTestClient([
      serviceUnavailable(),
      serviceUnavailable(),
      serviceUnavailable(),
      serviceUnavailable(),
    ]);
    const settled = settle(client.getJson(CONGRESS_MEMBERS_URL, memberListSchema));
    await vi.runAllTimersAsync();
    const error = rejectionOf(await settled);
    if (!(error instanceof HttpRetryExhaustedError)) {
      throw error;
    }
    expect(error.code).toBe('HTTP_RETRY_EXHAUSTED');
    expect(error.reason).toBe('max-attempts');
    expect(error.endpoint).toBe(CONGRESS_ENDPOINT);
    expect(error.attempts).toEqual([
      {
        attempt: 1,
        startedAt: '2026-09-27T12:00:00.000Z',
        durationMs: 0,
        outcome: { kind: 'status', status: 503, retryAfterMs: null },
        delayBeforeNextMs: 1_000,
      },
      {
        attempt: 2,
        startedAt: '2026-09-27T12:00:01.000Z',
        durationMs: 0,
        outcome: { kind: 'status', status: 503, retryAfterMs: null },
        delayBeforeNextMs: 2_000,
      },
      {
        attempt: 3,
        startedAt: '2026-09-27T12:00:03.000Z',
        durationMs: 0,
        outcome: { kind: 'status', status: 503, retryAfterMs: null },
        delayBeforeNextMs: 4_000,
      },
      {
        attempt: 4,
        startedAt: '2026-09-27T12:00:07.000Z',
        durationMs: 0,
        outcome: { kind: 'status', status: 503, retryAfterMs: null },
        delayBeforeNextMs: null,
      },
    ]);
    expect(error.context).toEqual({
      endpoint: CONGRESS_ENDPOINT,
      reason: 'max-attempts',
      attempts: error.attempts,
    });
    expect(error.message).toBe(
      `${CONGRESS_ENDPOINT} failed after 4 attempts (max-attempts); last: HTTP 503`,
    );
  });

  it('keeps the Census endpoint free of the query string (the address)', async () => {
    const { client } = createTestClient([serviceUnavailable(), serviceUnavailable()]);
    const settled = settle(client.getJson(censusUrl(), z.unknown()));
    await vi.runAllTimersAsync();
    const error = rejectionOf(await settled);
    if (!(error instanceof HttpRetryExhaustedError)) {
      throw error;
    }
    expect(error.attempts).toHaveLength(2);
    expect(error.endpoint).toBe(
      'GET https://geocoding.geo.census.gov/geocoder/geographies/onelineaddress',
    );
    expect(`${error.message} ${JSON.stringify(error.context)}`).not.toMatch(/Washington|address=/i);
  });

  it('honours a per-call maxAttempts', async () => {
    const { client, calls } = createTestClient([serviceUnavailable(), serviceUnavailable()]);
    const settled = settle(
      client.getJson(CONGRESS_MEMBERS_URL, memberListSchema, { maxAttempts: 1 }),
    );
    await vi.runAllTimersAsync();
    expect(rejectionOf(await settled)).toMatchObject({ attempts: [{ delayBeforeNextMs: null }] });
    expect(calls).toHaveLength(1);
  });
});
