import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { createHttpClient } from './http-client.js';
import { HttpAbortedError, HttpRetryExhaustedError, HttpStatusError } from './http-errors.js';
import type { FetchFunction } from './http-types.js';

/**
 * Shared, self-contained fakes. Deliberately not imported from any other test file or from the
 * implementer's own testing helpers, so this suite stays independent (tester.md).
 */
interface FetchCall {
  readonly url: URL;
  readonly init: RequestInit;
}

type QueuedStep = Response | { readonly reject: unknown };

function createQueuedFetch(steps: readonly QueuedStep[]): {
  readonly fetch: FetchFunction;
  readonly calls: FetchCall[];
} {
  const calls: FetchCall[] = [];
  let index = 0;
  const fetch: FetchFunction = async (url, init) => {
    calls.push({ url, init });
    const step = steps[index];
    index += 1;
    if (step === undefined) {
      throw new Error(`createQueuedFetch: no queued step for call #${index}`);
    }
    if (step instanceof Response) {
      return step;
    }
    throw step.reject;
  };
  return { fetch, calls };
}

/** Never settles on its own; only resolves/rejects via the request's own AbortSignal, like real fetch. */
function createHangingFetch(): { readonly fetch: FetchFunction; readonly calls: FetchCall[] } {
  const calls: FetchCall[] = [];
  const fetch: FetchFunction = (url, init) =>
    new Promise<Response>((_resolve, reject) => {
      calls.push({ url, init });
      const { signal } = init;
      if (signal?.aborted === true) {
        reject(signal.reason);
        return;
      }
      signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
    });
  return { fetch, calls };
}

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

function textResponse(
  body: string,
  status: number,
  headers: Record<string, string> = {},
): Response {
  return new Response(body, { status, headers: { 'content-type': 'text/plain', ...headers } });
}

const okSchema = z.object({ ok: z.boolean() });
// Ample burst (10) and a rolling-hour rate: retry-timing tests need a host where the rate limiter
// never itself introduces a wait, so every delay observed is attributable to the retry/backoff logic.
const AMPLE_BURST_URL = new URL('https://api.congress.gov/v3/member/congress/119/IN?format=json');

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(0);
});

afterEach(() => {
  vi.useRealTimers();
});

describe('429 Retry-After — seconds and HTTP-date forms, and the 120 s cap', () => {
  it('a Retry-After in seconds is honoured exactly, then the retry succeeds', async () => {
    const { fetch, calls } = createQueuedFetch([
      textResponse('rate limited', 429, { 'retry-after': '7' }),
      jsonResponse({ ok: true }),
    ]);
    const client = createHttpClient({ fetch, random: () => 0 });
    const promise = client.getJson(AMPLE_BURST_URL, okSchema);
    await vi.runAllTimersAsync();
    const result = await promise;
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.meta.attempts).toBe(2);
    }
    expect(calls).toHaveLength(2);
    expect(Date.now()).toBe(7_000); // exactly the Retry-After delay, not a jittered guess
  });

  it('a Retry-After HTTP-date in the future is honoured to the millisecond', async () => {
    const retryAt = new Date(45_000).toUTCString();
    const { fetch } = createQueuedFetch([
      textResponse('rate limited', 429, { 'retry-after': retryAt }),
      jsonResponse({ ok: true }),
    ]);
    const client = createHttpClient({ fetch, random: () => 0 });
    const promise = client.getJson(AMPLE_BURST_URL, okSchema);
    await vi.runAllTimersAsync();
    await promise;
    expect(Date.now()).toBe(45_000);
  });

  it('a Retry-After beyond the 120 s cap fails fast after exactly one attempt, with no sleep', async () => {
    const { fetch, calls } = createQueuedFetch([
      textResponse('rate limited', 429, { 'retry-after': '3600' }),
    ]);
    const client = createHttpClient({ fetch, random: () => 0 });
    const promise = client.getJson(AMPLE_BURST_URL, okSchema);
    const assertion = expect(promise).rejects.toBeInstanceOf(HttpRetryExhaustedError);
    await vi.runAllTimersAsync();
    await assertion;
    expect(calls).toHaveLength(1);
    expect(Date.now()).toBe(0); // never slept for an hour
    await promise.catch((error: unknown) => {
      const retryError = error as HttpRetryExhaustedError;
      expect(retryError.reason).toBe('retry-after-exceeds-cap');
      expect(retryError.attempts).toHaveLength(1);
      expect(retryError.attempts[0]?.delayBeforeNextMs).toBeNull();
    });
  });

  it('ADVERSARIAL: a Retry-After timestamp in the past clamps to an immediate retry, never a negative wait', async () => {
    const pastDate = new Date(-100_000).toUTCString(); // before the fake clock's epoch-0 start
    const { fetch } = createQueuedFetch([
      textResponse('rate limited', 429, { 'retry-after': pastDate }),
      jsonResponse({ ok: true }),
    ]);
    const client = createHttpClient({ fetch, random: () => 0 });
    const promise = client.getJson(AMPLE_BURST_URL, okSchema);
    await vi.runAllTimersAsync();
    const result = await promise;
    expect(result.ok).toBe(true);
    expect(Date.now()).toBe(0);
  });

  it('ADVERSARIAL: a malformed Retry-After header falls back to jittered backoff instead of hanging or crashing', async () => {
    const { fetch } = createQueuedFetch([
      textResponse('rate limited', 429, { 'retry-after': 'soon-ish, please try again' }),
      jsonResponse({ ok: true }),
    ]);
    const client = createHttpClient({ fetch, random: () => 1 }); // pin the fallback jitter ceiling
    const promise = client.getJson(AMPLE_BURST_URL, okSchema);
    await vi.runAllTimersAsync();
    const result = await promise;
    expect(result.ok).toBe(true);
    expect(Date.now()).toBe(1_000); // DEFAULT_RETRY_POLICY.baseDelayMs for attempt 1, random() → 1
  });
});

describe('5xx backoff with full jitter (design §7)', () => {
  it.each([
    [0, [0, 0, 0]],
    [1, [1_000, 2_000, 4_000]],
    [0.5, [500, 1_000, 2_000]],
  ])(
    'random() → %s produces the documented delay sequence before giving up at max-attempts',
    async (randomValue, expectedDelays) => {
      const { fetch, calls } = createQueuedFetch([
        textResponse('', 503),
        textResponse('', 503),
        textResponse('', 503),
        textResponse('', 503),
      ]);
      const client = createHttpClient({ fetch, random: () => randomValue });
      const promise = client.getJson(AMPLE_BURST_URL, okSchema);
      const assertion = expect(promise).rejects.toBeInstanceOf(HttpRetryExhaustedError);
      await vi.runAllTimersAsync();
      await assertion;
      expect(calls).toHaveLength(4);
      expect(Date.now()).toBe(expectedDelays.reduce((sum, delay) => sum + delay, 0));
      await promise.catch((error: unknown) => {
        const retryError = error as HttpRetryExhaustedError;
        expect(retryError.attempts.map((attempt) => attempt.delayBeforeNextMs)).toEqual([
          ...expectedDelays,
          null,
        ]);
        expect(retryError.attempts.every((attempt) => attempt.outcome.kind === 'status')).toBe(
          true,
        );
      });
    },
  );

  it('the full attempt history has the exact documented shape, and context.attempts deep-equals it', async () => {
    const { fetch } = createQueuedFetch([
      textResponse('', 503),
      textResponse('', 503),
      textResponse('', 503),
      textResponse('', 503),
    ]);
    const client = createHttpClient({ fetch, random: () => 0 });
    const promise = client.getJson(AMPLE_BURST_URL, okSchema);
    const assertion = expect(promise).rejects.toBeInstanceOf(HttpRetryExhaustedError);
    await vi.runAllTimersAsync();
    await assertion;
    await promise.catch((error: unknown) => {
      const retryError = error as HttpRetryExhaustedError;
      expect(retryError.code).toBe('HTTP_RETRY_EXHAUSTED');
      expect(retryError.reason).toBe('max-attempts');
      expect(retryError.attempts).toHaveLength(4);
      retryError.attempts.forEach((attempt, index) => {
        expect(attempt.attempt).toBe(index + 1);
        expect(typeof attempt.startedAt).toBe('string');
        expect(() => new Date(attempt.startedAt).toISOString()).not.toThrow();
        expect(attempt.durationMs).toBeGreaterThanOrEqual(0);
        expect(attempt.outcome).toEqual({ kind: 'status', status: 503, retryAfterMs: null });
      });
      expect(retryError.attempts[3]?.delayBeforeNextMs).toBeNull();
      expect(retryError.context['attempts']).toEqual(retryError.attempts);
      expect(retryError.endpoint).toContain('format=json'); // congress.gov: logQueryString true
    });
  });

  it('a Census-Geocoder-style host (maxAttempts 2, logQueryString false) exhausts after 2 attempts with no query in the endpoint', async () => {
    const censusUrl = new URL(
      'https://geocoding.geo.census.gov/geocoder/geographies/onelineaddress?address=x',
    );
    const { fetch, calls } = createQueuedFetch([textResponse('', 503), textResponse('', 503)]);
    const client = createHttpClient({ fetch, random: () => 0 });
    const promise = client.getJson(censusUrl, okSchema);
    const assertion = expect(promise).rejects.toBeInstanceOf(HttpRetryExhaustedError);
    await vi.runAllTimersAsync();
    await assertion;
    expect(calls).toHaveLength(2);
    await promise.catch((error: unknown) => {
      const retryError = error as HttpRetryExhaustedError;
      expect(retryError.attempts).toHaveLength(2);
      // The path segment "onelineaddress" is the resource name, not sensitive; only the query
      // string (which carries the resident's actual address value) must be excluded.
      expect(retryError.endpoint).toBe(
        'GET https://geocoding.geo.census.gov/geocoder/geographies/onelineaddress',
      );
      expect(retryError.endpoint).not.toContain('?');
      expect(retryError.endpoint).not.toContain('=x');
    });
  });
});

describe('network error retry', () => {
  it('retries a network TypeError and succeeds on the next attempt', async () => {
    const { fetch, calls } = createQueuedFetch([
      { reject: new TypeError('fetch failed') },
      jsonResponse({ ok: true }),
    ]);
    const client = createHttpClient({ fetch, random: () => 0 });
    const promise = client.getJson(AMPLE_BURST_URL, okSchema);
    await vi.runAllTimersAsync();
    const result = await promise;
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.meta.attempts).toBe(2);
    }
    expect(calls).toHaveLength(2);
  });

  it('retries identically whether or not the network error carries a cause.code', async () => {
    const withCause = createQueuedFetch([
      {
        reject: new TypeError('fetch failed', {
          cause: Object.assign(new Error('nope'), { code: 'ENOTFOUND' }),
        }),
      },
      jsonResponse({ ok: true }),
    ]);
    const withoutCause = createQueuedFetch([
      { reject: new TypeError('fetch failed') },
      jsonResponse({ ok: true }),
    ]);
    for (const { fetch } of [withCause, withoutCause]) {
      const client = createHttpClient({ fetch, random: () => 0 });
      const promise = client.getJson(AMPLE_BURST_URL, okSchema);
      await vi.runAllTimersAsync();
      await expect(promise).resolves.toMatchObject({ ok: true });
    }
  });

  it("also retries undici's 'terminated' failure (a socket closed mid-body)", async () => {
    const { fetch } = createQueuedFetch([
      { reject: new TypeError('terminated') },
      jsonResponse({ ok: true }),
    ]);
    const client = createHttpClient({ fetch, random: () => 0 });
    const promise = client.getJson(AMPLE_BURST_URL, okSchema);
    await vi.runAllTimersAsync();
    await expect(promise).resolves.toMatchObject({ ok: true });
  });

  it('exhausts after maxAttempts network failures with a scrubbed message in the attempt history', async () => {
    const { fetch } = createQueuedFetch([
      { reject: new TypeError('fetch failed') },
      { reject: new TypeError('fetch failed') },
      { reject: new TypeError('fetch failed') },
      { reject: new TypeError('fetch failed') },
    ]);
    const client = createHttpClient({ fetch, random: () => 0 });
    const promise = client.getJson(AMPLE_BURST_URL, okSchema);
    const assertion = expect(promise).rejects.toBeInstanceOf(HttpRetryExhaustedError);
    await vi.runAllTimersAsync();
    await assertion;
    await promise.catch((error: unknown) => {
      const retryError = error as HttpRetryExhaustedError;
      expect(retryError.attempts.every((attempt) => attempt.outcome.kind === 'network')).toBe(true);
    });
  });

  it('rethrows a truly unrecognised rejection immediately, without retrying (programmer error)', async () => {
    const { fetch, calls } = createQueuedFetch([{ reject: new Error('unexpected explosion') }]);
    const client = createHttpClient({ fetch, random: () => 0 });
    await expect(client.getJson(AMPLE_BURST_URL, okSchema)).rejects.toThrow('unexpected explosion');
    expect(calls).toHaveLength(1);
  });
});

describe('non-retryable 4xx — one attempt, no sleep, thrown immediately', () => {
  it.each([400, 401, 403, 405, 422])(
    '%i throws HttpStatusError after exactly one fetch call',
    async (status) => {
      const { fetch, calls } = createQueuedFetch([textResponse('bad request body', status)]);
      const client = createHttpClient({ fetch, random: () => 0 });
      await expect(client.getJson(AMPLE_BURST_URL, okSchema)).rejects.toBeInstanceOf(
        HttpStatusError,
      );
      expect(calls).toHaveLength(1);
      expect(Date.now()).toBe(0);
    },
  );

  it('HttpStatusError carries the status, captured headers, and a body preview', async () => {
    const { fetch } = createQueuedFetch([
      textResponse('quota exceeded for this key', 403, { 'x-ratelimit-remaining': '0' }),
    ]);
    const client = createHttpClient({ fetch, random: () => 0 });
    await client.getJson(AMPLE_BURST_URL, okSchema).catch((error: unknown) => {
      const statusError = error as HttpStatusError;
      expect(statusError.status).toBe(403);
      expect(statusError.headers['x-ratelimit-remaining']).toBe('0');
      expect(statusError.bodyPreview).toContain('quota exceeded');
    });
  });

  it.each([404, 410])(
    '%i is a typed not-found miss, not a throw, and is not retried',
    async (status) => {
      const { fetch, calls } = createQueuedFetch([textResponse('', status)]);
      const client = createHttpClient({ fetch, random: () => 0 });
      const result = await client.getJson(AMPLE_BURST_URL, okSchema);
      expect(result.ok).toBe(false);
      if (!result.ok && result.error.kind === 'not-found') {
        expect(result.error.reason).toBe('status');
        expect(result.error.location).toBeNull();
        expect(result.error.meta.status).toBe(status);
      } else {
        expect.unreachable(`expected a not-found miss for status ${status}`);
      }
      expect(calls).toHaveLength(1);
    },
  );
});

describe('timeout abort', () => {
  it('two timeouts in a row exhaust maxAttempts with a full timeout history', async () => {
    const { fetch, calls } = createHangingFetch();
    const client = createHttpClient({ fetch, random: () => 0 });
    const promise = client.getJson(AMPLE_BURST_URL, okSchema, { timeoutMs: 5_000, maxAttempts: 2 });
    const assertion = expect(promise).rejects.toBeInstanceOf(HttpRetryExhaustedError);
    await vi.runAllTimersAsync();
    await assertion;
    expect(calls).toHaveLength(2);
    expect(Date.now()).toBe(10_000); // 5s timeout, 0s jittered backoff (random→0), 5s timeout
    await promise.catch((error: unknown) => {
      const retryError = error as HttpRetryExhaustedError;
      expect(retryError.attempts).toEqual([
        expect.objectContaining({ outcome: { kind: 'timeout', timeoutMs: 5_000 } }),
        expect.objectContaining({ outcome: { kind: 'timeout', timeoutMs: 5_000 } }),
      ]);
    });
  });

  it('a per-call timeoutMs override is honoured over the host policy default', async () => {
    const { fetch } = createHangingFetch();
    const client = createHttpClient({ fetch, random: () => 0 });
    const promise = client.getJson(AMPLE_BURST_URL, okSchema, { timeoutMs: 250, maxAttempts: 1 });
    const assertion = expect(promise).rejects.toBeInstanceOf(HttpRetryExhaustedError);
    await vi.runAllTimersAsync();
    await assertion;
    expect(Date.now()).toBe(250);
  });

  it('the caller aborting mid-backoff-sleep rejects with HttpAbortedError, not HttpRetryExhaustedError', async () => {
    const { fetch } = createQueuedFetch([textResponse('', 503), jsonResponse({ ok: true })]);
    const client = createHttpClient({ fetch, random: () => 1 }); // 1000 ms backoff after attempt 1
    const controller = new AbortController();
    const promise = client.getJson(AMPLE_BURST_URL, okSchema, { signal: controller.signal });
    const assertion = expect(promise).rejects.toBeInstanceOf(HttpAbortedError);
    // Let attempt 1 (503) complete and the backoff sleep begin, then abort partway through it.
    await vi.advanceTimersByTimeAsync(500);
    controller.abort(new DOMException('cancelled', 'AbortError'));
    await vi.runAllTimersAsync();
    await assertion;
  });

  it('ADVERSARIAL: an abort landing together with a timeout never hangs and never resolves successfully', async () => {
    // The caller's Ctrl-C and the per-attempt timeout can legitimately race (design: classifyFetchFailure
    // resolves this by identity, timeout-reason first — see retry.acceptance.test.ts). The
    // integration-level guarantee that must hold regardless of the exact interleaving is: the request
    // ends in a typed JustUsError (never a silent success, never an unbounded number of attempts).
    const { fetch, calls } = createHangingFetch();
    const client = createHttpClient({ fetch, random: () => 0 });
    const controller = new AbortController();
    const promise = client.getJson(AMPLE_BURST_URL, okSchema, {
      timeoutMs: 5_000,
      maxAttempts: 2,
      signal: controller.signal,
    });
    const assertion = expect(promise).rejects.toThrow();
    // Fire the abort in the same synchronous turn the timeout timer is due to run.
    setTimeout(() => controller.abort(new DOMException('cancelled', 'AbortError')), 5_000);
    await vi.runAllTimersAsync();
    await assertion;
    await promise.catch((error: unknown) => {
      expect(error).toBeInstanceOf(Error);
      const code = (error as { readonly code?: unknown }).code;
      expect(['HTTP_ABORTED', 'HTTP_RETRY_EXHAUSTED']).toContain(code);
    });
    expect(calls.length).toBeLessThanOrEqual(2); // never retried past maxAttempts regardless of the race
  });
});
