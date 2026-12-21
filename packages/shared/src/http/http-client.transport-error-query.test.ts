import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { hasErrorCode, SHARED_ERROR_CODES } from '../errors/just-us-error.js';
import { createLogger, serializeError } from '../logging/create-logger.js';
import { type Clock, systemClock } from './clock.js';
import { perMinute } from './host-policy.js';
import { createHttpClient, type HttpClientOptions } from './http-client.js';
import {
  HttpAbortedError,
  HttpFixtureMissingError,
  HttpRetryExhaustedError,
} from './http-errors.js';
import {
  type FetchStep,
  HANG_UNTIL_ABORTED,
  logCapture,
  rejectionOf,
  rejectWith,
  settle,
  sleepRecordingClock,
} from './testing/fake-http.js';
import {
  collectQuerySecrets,
  QUERY_WITHHELD_MARKER,
  SanitizedTransportError,
} from './transport-error-sanitizer.js';

/**
 * M1-15 AC1/AC2: a transport whose error text embeds the request URL leaks none of a private host's
 * query through the thrown error (message, stack, attempts, cause chain) or any log line, on the
 * network, unknown and aborted paths. Query values are invented.
 */

const START = Date.parse('2026-12-21T12:00:00.000Z');
const SCRIPTED_ATTEMPTS = 10;
const anySchema = z.unknown();

function censusUrl(): URL {
  const url = new URL('https://geocoding.geo.census.gov/geocoder/geographies/coordinates');
  url.searchParams.set('x', '-86.1581');
  url.searchParams.set('y', '39.7684');
  url.searchParams.set('address', '200 Example Ave');
  url.searchParams.set('benchmark', 'Public_AR_Current');
  return url;
}

function publicUrl(): URL {
  return new URL(
    'https://api.congress.gov/v3/bill/119?format=json&fromDateTime=2026-12-01T00:00:00Z',
  );
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(START);
});
afterEach(() => {
  vi.useRealTimers();
});

function build(steps: readonly FetchStep[]) {
  const capture = logCapture();
  const logger = createLogger({ level: 'debug', destination: capture.destination });
  const calls: string[] = [];
  const recording = sleepRecordingClock();
  const scripted = [...steps];
  const client = createHttpClient({
    fetch: (url, init) => {
      calls.push(url.href);
      const step = scripted[calls.length - 1];
      if (step === undefined) {
        return Promise.reject(new Error('no step scripted'));
      }
      if (step.kind === 'reject') {
        return Promise.reject(step.error);
      }
      if (step.kind === 'hang') {
        return new Promise<Response>((_resolve, reject) => {
          init.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true });
        });
      }
      return Promise.resolve(
        new Response(step.body, { status: step.status, headers: step.headers }),
      );
    },
    clock: recording.clock,
    random: () => 0,
    logger,
  });
  return { client, capture, logger, calls };
}

async function run<T>(promise: Promise<T>): Promise<unknown> {
  const settled = settle(promise);
  await vi.runAllTimersAsync();
  return rejectionOf(await settled);
}

function networkFailureEmbedding(text: string): TypeError {
  const cause = Object.assign(new Error(`connect ECONNREFUSED via proxy ${text}`), {
    code: 'ECONNREFUSED',
  });
  return new TypeError('fetch failed', { cause });
}

/** Asserts no secret, and no request text after a "?", appears anywhere in `text`. */
function expectNoQueryIn(text: string, url: URL): void {
  for (const secret of collectQuerySecrets(url)) {
    expect(text.toLowerCase()).not.toContain(secret.toLowerCase());
  }
  for (const fragment of [
    '-86.1581',
    '39.7684',
    '200 Example Ave',
    '200+Example+Ave',
    'x=',
    'y=',
  ]) {
    expect(text).not.toContain(fragment);
  }
  expect(text).not.toMatch(/\?[A-Za-z0-9%+_=&.-]/);
}

/** Everything the thrown error and the logs can show, including a caller-style `logger.error({ err })`. */
function everythingVisible(
  thrown: unknown,
  built: ReturnType<typeof build>,
): { readonly all: string; readonly serialized: string } {
  built.logger.error({ err: thrown }, 'lookup failed');
  const serialized = JSON.stringify(serializeError(thrown));
  const ownFields =
    thrown instanceof Error ? JSON.stringify(thrown, Object.getOwnPropertyNames(thrown)) : '';
  return {
    all: [String(thrown), serialized, ownFields, built.capture.raw()].join('\n'),
    serialized,
  };
}

describe('network path on the Census host', () => {
  it.each([
    ['the full href', (url: URL): string => url.href],
    [
      'the decoded search',
      (url: URL): string => decodeURIComponent(url.search.replaceAll('+', ' ')),
    ],
    ['the "?"-less query', (url: URL): string => url.search.slice(1)],
  ])(
    'strips %s from the retry-exhausted error, its attempts, its causes and every log line',
    async (_label, embed) => {
      const url = censusUrl();
      const steps = Array.from({ length: SCRIPTED_ATTEMPTS }, () =>
        rejectWith(networkFailureEmbedding(embed(url))),
      );
      const built = build(steps);
      const thrown = await run(built.client.getJson(url, anySchema));

      expect(thrown).toBeInstanceOf(HttpRetryExhaustedError);
      const exhausted = thrown as HttpRetryExhaustedError;
      expect(exhausted.attempts.length).toBeGreaterThan(1);
      for (const attempt of exhausted.attempts) {
        expect(attempt.outcome).toMatchObject({
          kind: 'network',
          errorName: 'TypeError',
          errorCode: 'ECONNREFUSED',
        });
        expectNoQueryIn(JSON.stringify(attempt.outcome), url);
      }
      expect(exhausted.message).toContain(QUERY_WITHHELD_MARKER);
      expect(exhausted.cause).toBeInstanceOf(SanitizedTransportError);
      expect((exhausted.cause as Error).cause).toMatchObject({ code: 'ECONNREFUSED' });

      const { all, serialized } = everythingVisible(thrown, built);
      expectNoQueryIn(all, url);
      expect(serialized).toContain(QUERY_WITHHELD_MARKER);
      const warnLines = built.capture
        .records()
        .filter((record) => record.msg === 'HTTP attempt failed; retrying');
      expect(warnLines.length).toBe(exhausted.attempts.length - 1);
      expect(JSON.stringify(warnLines)).toContain(QUERY_WITHHELD_MARKER);
    },
  );
});

describe('unknown path on the Census host', () => {
  it.each([
    ['the full href', (url: URL): string => url.href],
    ['the decoded search', (url: URL): string => decodeURIComponent(url.search)],
    ['the "?"-less query', (url: URL): string => url.search.slice(1)],
  ])(
    'rethrows a sanitised copy for %s, once, with the first line intact',
    async (_label, embed) => {
      const url = censusUrl();
      const built = build([rejectWith(new Error(`proxy refused the request\nfor ${embed(url)}`))]);
      const thrown = await run(built.client.getJson(url, anySchema));

      expect(thrown).toBeInstanceOf(SanitizedTransportError);
      const copy = thrown as SanitizedTransportError;
      expect(copy.name).toBe('Error');
      expect(copy.message.split('\n')[0]).toBe('proxy refused the request');
      expect(copy.stack).toContain('proxy refused the request');
      expect(built.calls).toHaveLength(1);
      expectNoQueryIn(everythingVisible(thrown, built).all, url);
    },
  );
});

describe('aborted path on the Census host', () => {
  it('sanitises a caller reason that embeds the URL when the request is in flight', async () => {
    const url = censusUrl();
    const built = build([HANG_UNTIL_ABORTED]);
    const controller = new AbortController();
    const pending = settle(built.client.getJson(url, anySchema, { signal: controller.signal }));
    await vi.advanceTimersByTimeAsync(0);
    controller.abort(new Error(`cancelled ${url.href}`));
    await vi.runAllTimersAsync();
    const thrown = rejectionOf(await pending);

    expect(hasErrorCode(thrown, SHARED_ERROR_CODES.HTTP_ABORTED)).toBe(true);
    expect((thrown as HttpAbortedError).cause).toBeInstanceOf(SanitizedTransportError);
    expect(((thrown as HttpAbortedError).cause as Error).message).toContain(QUERY_WITHHELD_MARKER);
    expectNoQueryIn(everythingVisible(thrown, built).all, url);
  });

  it('sanitises the reason of a signal that was aborted before the request started', async () => {
    const url = censusUrl();
    const built = build([]);
    const thrown = await run(
      built.client.getJson(url, anySchema, { signal: AbortSignal.abort(`stopped at ${url.href}`) }),
    );

    expect(thrown).toBeInstanceOf(HttpAbortedError);
    expect((thrown as HttpAbortedError).cause).toBe(
      `stopped at https://geocoding.geo.census.gov/geocoder/geographies/coordinates${QUERY_WITHHELD_MARKER}`,
    );
    expect(built.calls).toHaveLength(0);
    expectNoQueryIn(everythingVisible(thrown, built).all, url);
  });
});

describe('scope: hosts that may log their query', () => {
  it('keeps the raw network error as the retry-exhausted cause', async () => {
    const raw = networkFailureEmbedding(publicUrl().href);
    const built = build(Array.from({ length: SCRIPTED_ATTEMPTS }, () => rejectWith(raw)));
    const thrown = await run(built.client.getJson(publicUrl(), anySchema));
    expect(thrown).toBeInstanceOf(HttpRetryExhaustedError);
    expect((thrown as HttpRetryExhaustedError).cause).toBe(raw);
  });

  it('rethrows an unknown error by reference', async () => {
    const raw = new Error(`proxy refused ${publicUrl().href}`);
    const built = build([rejectWith(raw)]);
    expect(await run(built.client.getJson(publicUrl(), anySchema))).toBe(raw);
  });
});

describe('our own typed errors from the transport', () => {
  it('rethrows HttpFixtureMissingError by reference on the Census host', async () => {
    const url = censusUrl();
    const fixtureMissing = new HttpFixtureMissingError({
      method: 'GET',
      url: 'fixture-only',
      file: 'fixtures/missing.json',
    });
    const built = build([rejectWith(fixtureMissing)]);
    const thrown = await run(built.client.getJson(url, anySchema));
    expect(thrown).toBe(fixtureMissing);
    expect(hasErrorCode(thrown, SHARED_ERROR_CODES.HTTP_FIXTURE_MISSING)).toBe(true);
  });

  it('keeps the identity of our own error but replaces a URL-echoing cause with its sanitised copy', async () => {
    const url = censusUrl();
    const rawCause = new Error(`under ${url.href}`);
    const own = new HttpRetryExhaustedError({
      endpoint: 'GET https://geocoding.geo.census.gov/geocoder/geographies/coordinates',
      reason: 'max-attempts',
      attempts: [],
      cause: rawCause,
    });
    const built = build([rejectWith(own)]);
    const thrown = await run(built.client.getJson(url, anySchema));
    expect(thrown).toBe(own);
    expect(own.cause).toBeInstanceOf(SanitizedTransportError);
    expect(rawCause.message).toContain(url.search);
    expectNoQueryIn(everythingVisible(thrown, built).all, url);
  });

  it('clones our own error when its cause cannot be redefined, keeping class and code', async () => {
    const url = censusUrl();
    const own = new HttpFixtureMissingError({ method: 'GET', url: 'fixture-only', file: 'f.json' });
    Object.defineProperty(own, 'cause', { value: new Error(`under ${url.href}`) });
    const built = build([rejectWith(own)]);
    const thrown = await run(built.client.getJson(url, anySchema));
    expect(thrown).toBeInstanceOf(HttpFixtureMissingError);
    expect(hasErrorCode(thrown, SHARED_ERROR_CODES.HTTP_FIXTURE_MISSING)).toBe(true);
    expect((thrown as Error).cause).toBeInstanceOf(SanitizedTransportError);
    expectNoQueryIn(everythingVisible(thrown, built).all, url);
  });
});

/**
 * A client whose clock aborts the caller's controller with `reason` on the first sleep after the first
 * fetch: the backoff sleep after a failed attempt, or the rate-limit wait of a second request.
 */
function buildAbortingOnSleep(
  steps: readonly FetchStep[],
  reason: unknown,
  hosts: HttpClientOptions['hosts'] = undefined,
) {
  const capture = logCapture();
  const logger = createLogger({ level: 'debug', destination: capture.destination });
  const controller = new AbortController();
  const calls: string[] = [];
  const clock: Clock = {
    now: systemClock.now,
    sleep: (ms, signal) => {
      if (calls.length >= 1 && !controller.signal.aborted) {
        controller.abort(reason);
      }
      return systemClock.sleep(ms, signal);
    },
  };
  const client = createHttpClient({
    fetch: (url) => {
      calls.push(url.href);
      const step = steps[calls.length - 1];
      if (step === undefined) {
        return Promise.reject(new Error('no step scripted'));
      }
      if (step.kind === 'reject') {
        return Promise.reject(step.error);
      }
      if (step.kind === 'respond') {
        return Promise.resolve(
          new Response(step.body, { status: step.status, headers: step.headers }),
        );
      }
      return Promise.reject(new Error('hang is not used here'));
    },
    clock,
    random: () => 0,
    logger,
    hosts,
  });
  return { client, capture, logger, calls, signal: controller.signal };
}

describe('the other failure paths on the Census host', () => {
  it('abort during the backoff sleep: the aborted error, its causes, stack and log lines are clean', async () => {
    const url = censusUrl();
    const built = buildAbortingOnSleep(
      [
        rejectWith(networkFailureEmbedding(url.href)),
        rejectWith(networkFailureEmbedding(url.href)),
      ],
      new Error(`cancelled during backoff for ${url.href}`),
    );
    const thrown = await run(built.client.getJson(url, anySchema, { signal: built.signal }));

    expect(thrown).toBeInstanceOf(HttpAbortedError);
    expect(built.calls).toHaveLength(1);
    const cause = (thrown as HttpAbortedError).cause;
    expect(cause).toBeInstanceOf(SanitizedTransportError);
    expect((cause as Error).message).toContain(QUERY_WITHHELD_MARKER);
    expect((cause as Error).stack).toContain(QUERY_WITHHELD_MARKER);
    expect(
      built.capture.records().filter((record) => record.msg === 'HTTP attempt failed; retrying'),
    ).toHaveLength(1);
    expectNoQueryIn(everythingVisible(thrown, built).all, url);
  });

  it('abort during the rate-limit wait: the aborted error, its causes, stack and log lines are clean', async () => {
    const url = censusUrl();
    const built = buildAbortingOnSleep(
      [
        {
          kind: 'respond',
          status: 200,
          body: '{}',
          headers: { 'content-type': 'application/json' },
        },
      ],
      new Error(`cancelled in the queue for ${url.href}`),
      { 'geocoding.geo.census.gov': { rateLimit: perMinute(1, 1) } },
    );
    const first = settle(built.client.getJson(url, anySchema, { signal: built.signal }));
    await vi.runAllTimersAsync();
    expect((await first).status).toBe('fulfilled');
    const thrown = await run(built.client.getJson(url, anySchema, { signal: built.signal }));

    expect(thrown).toBeInstanceOf(HttpAbortedError);
    expect(built.calls).toHaveLength(1);
    const cause = (thrown as HttpAbortedError).cause;
    expect(cause).toBeInstanceOf(SanitizedTransportError);
    expect((cause as Error).message).toContain(QUERY_WITHHELD_MARKER);
    expectNoQueryIn(everythingVisible(thrown, built).all, url);
  });

  it('timeouts on every attempt: the retry-exhausted error carries a sanitised copy and nothing leaks', async () => {
    const url = censusUrl();
    const built = build(Array.from({ length: SCRIPTED_ATTEMPTS }, () => HANG_UNTIL_ABORTED));
    const thrown = await run(built.client.getJson(url, anySchema));

    expect(thrown).toBeInstanceOf(HttpRetryExhaustedError);
    const exhausted = thrown as HttpRetryExhaustedError;
    for (const attempt of exhausted.attempts) {
      expect(attempt.outcome.kind).toBe('timeout');
    }
    expect(exhausted.cause).toBeInstanceOf(SanitizedTransportError);
    expect((exhausted.cause as Error).name).toBe('TimeoutError');
    expect(
      built.capture.records().filter((record) => record.msg === 'HTTP attempt failed; retrying'),
    ).toHaveLength(exhausted.attempts.length - 1);
    expectNoQueryIn(everythingVisible(thrown, built).all, url);
  });

  it('withholds a truncated echo after the request path (prefix rule), in text and JSON', async () => {
    const url = censusUrl();
    const truncated = `${url.origin}${url.pathname}?x=-86.15`;
    for (const text of [`via ${truncated}…`, JSON.stringify({ url: truncated })]) {
      const built = build([rejectWith(new Error(`proxy refused ${text}`))]);
      const thrown = (await run(built.client.getJson(url, anySchema))) as Error;
      expect(thrown.message).toContain(`${url.pathname}${QUERY_WITHHELD_MARKER}`);
      expectNoQueryIn(everythingVisible(thrown, built).all, url);
      expect(thrown.message).not.toContain('-86.15');
    }
  });

  it("falls back to a sanitised copy when our own error's cause getter throws a URL-echoing error", async () => {
    const url = censusUrl();
    const own = new HttpFixtureMissingError({ method: 'GET', url: 'fixture-only', file: 'f.json' });
    Object.defineProperty(own, 'cause', {
      get(): never {
        throw new Error(`cause exploded for ${url.href}`);
      },
    });
    const built = build([rejectWith(own)]);
    const thrown = await run(built.client.getJson(url, anySchema));

    expect(thrown).toBeInstanceOf(SanitizedTransportError);
    expect((thrown as SanitizedTransportError).name).toBe('HttpFixtureMissingError');
    expectNoQueryIn(everythingVisible(thrown, built).all, url);
  });
});

describe('scope: abort reasons on a host that may log its query', () => {
  it("keeps the caller's reason as HttpAbortedError.cause by reference, in flight and pre-aborted", async () => {
    const reason = new Error(`cancelled ${publicUrl().href}`);
    const inFlight = build([HANG_UNTIL_ABORTED]);
    const controller = new AbortController();
    const pending = settle(
      inFlight.client.getJson(publicUrl(), anySchema, { signal: controller.signal }),
    );
    await vi.advanceTimersByTimeAsync(0);
    controller.abort(reason);
    await vi.runAllTimersAsync();
    const inFlightThrown = rejectionOf(await pending);
    expect(inFlightThrown).toBeInstanceOf(HttpAbortedError);
    expect((inFlightThrown as HttpAbortedError).cause).toBe(reason);

    const preAborted = build([]);
    const preAbortedThrown = await run(
      preAborted.client.getJson(publicUrl(), anySchema, { signal: AbortSignal.abort(reason) }),
    );
    expect((preAbortedThrown as HttpAbortedError).cause).toBe(reason);
  });
});
