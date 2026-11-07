import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { createLogger } from '../logging/create-logger.js';
import type { DailyBudgetUsage } from './daily-budget.js';
import { DEFAULT_HOST_POLICIES, DEFAULT_RETRY_POLICY, perSecond } from './host-policy.js';
import { createHttpClient, type HttpClientOptions } from './http-client.js';
import { HttpHostPausedError, HttpRetryExhaustedError } from './http-errors.js';
import type { FetchFunction } from './http-types.js';
import {
  type FetchStep,
  fulfilledValue,
  logCapture,
  rejectionOf,
  respond,
  respondJson,
  scriptedFetch,
  settle,
  sleepRecordingClock,
  successOf,
} from './testing/fake-http.js';
import { CONGRESS_MEMBER_LIST_JSON } from './testing/research-samples.js';

/**
 * M1-12 AC1 and AC2, tested from the card's wording and the design's public interfaces only:
 * a Retry-After beyond the 120 s cap pauses the host; a 429 without a usable Retry-After waits
 * at least a floor. Fake timers drive everything; no network.
 */

const START = Date.parse('2026-10-03T12:00:00.000Z');
const HOUR_MS = 3_600_000;
const CONGRESS_URL = new URL('https://api.congress.gov/v3/member/congress/119/IN?format=json');
const CONGRESS_ENDPOINT = 'GET https://api.congress.gov/v3/member/congress/119/IN?format=json';
const OPENSTATES_URL = new URL('https://v3.openstates.org/people?jurisdiction=Indiana');
const SENATE_URL = new URL(
  'https://www.senate.gov/legislative/LIS/roll_call_lists/vote_menu_119_2.xml',
);
const anySchema = z.unknown();

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(START);
});
afterEach(() => {
  vi.useRealTimers();
});

function build(
  steps: readonly FetchStep[],
  options: Omit<HttpClientOptions, 'fetch' | 'clock'> = {},
) {
  const fake = scriptedFetch(steps);
  const recording = sleepRecordingClock();
  const client = createHttpClient({
    random: () => 0,
    ...options,
    fetch: fake.fetch,
    clock: recording.clock,
  });
  return { client, calls: fake.calls, sleeps: recording.sleeps };
}

const tooMany = (retryAfter?: string): FetchStep =>
  respond(
    429,
    '{"error":"over limit"}',
    retryAfter === undefined ? {} : { 'retry-after': retryAfter },
  );
const unavailable = (retryAfter?: string): FetchStep =>
  respond(503, 'down', retryAfter === undefined ? {} : { 'retry-after': retryAfter });
const ok = (): FetchStep => respondJson(CONGRESS_MEMBER_LIST_JSON);
const offsets = (calls: readonly { readonly at: number }[]): readonly number[] =>
  calls.map((call) => call.at - START);

async function failureOf(promise: Promise<unknown>): Promise<unknown> {
  const settled = settle(promise);
  await vi.advanceTimersByTimeAsync(0);
  return rejectionOf(await settled);
}

describe('AC1: Retry-After at and beyond the 120 s cap', () => {
  it('exactly at the cap (120 s) is slept and retried; the host is not paused', async () => {
    const { client, calls, sleeps } = build([tooMany('120'), ok()]);
    const settled = settle(client.getJson(CONGRESS_URL, anySchema));
    await vi.runAllTimersAsync();
    expect(successOf(fulfilledValue(await settled)).meta.attempts).toBe(2);
    expect(sleeps).toEqual([120_000]);
    expect(offsets(calls)).toEqual([0, 120_000]);
  });

  it('one second over the cap ends the request with hostPausedUntil = now + Retry-After', async () => {
    const { client, calls } = build([tooMany('121')]);
    const error = await failureOf(client.getJson(CONGRESS_URL, anySchema));
    expect(error).toBeInstanceOf(HttpRetryExhaustedError);
    const exhausted = error as HttpRetryExhaustedError;
    expect(exhausted.reason).toBe('retry-after-exceeds-cap');
    expect(exhausted.attempts).toHaveLength(1);
    expect(exhausted.hostPausedUntil).toBe(new Date(START + 121_000).toISOString());
    expect(exhausted.message).toContain(`host paused until ${exhausted.hostPausedUntil}`);
    expect(exhausted.context).toMatchObject({ hostPausedUntil: exhausted.hostPausedUntil });
    expect(calls).toHaveLength(1);
  });

  it('an HTTP-date Retry-After is treated like the same number of seconds, at the cap and beyond it', async () => {
    const atCap = build([tooMany(new Date(START + 120_000).toUTCString()), ok()]);
    const settledAtCap = settle(atCap.client.getJson(CONGRESS_URL, anySchema));
    await vi.runAllTimersAsync();
    expect(successOf(fulfilledValue(await settledAtCap)).meta.attempts).toBe(2);

    const beyond = build([tooMany(new Date(START + HOUR_MS).toUTCString())]);
    const error = (await failureOf(
      beyond.client.getJson(CONGRESS_URL, anySchema),
    )) as HttpRetryExhaustedError;
    expect(error.reason).toBe('retry-after-exceeds-cap');
    expect(error.hostPausedUntil).toBe(new Date(START + HOUR_MS).toISOString());
  });

  it('a Retry-After above maxHostPauseMs (1 h) is clamped to one hour and the warn line names both numbers', async () => {
    const capture = logCapture();
    const logger = createLogger({ level: 'warn', destination: capture.destination });
    const { client } = build([tooMany('7200')], { logger });
    const error = (await failureOf(
      client.getJson(CONGRESS_URL, anySchema),
    )) as HttpRetryExhaustedError;
    expect(error.hostPausedUntil).toBe(new Date(START + HOUR_MS).toISOString());
    const lines = capture.records().filter((line) => String(line.msg).includes('paused'));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ level: 40, retryAfterMs: 7_200_000, pauseMs: HOUR_MS });
    expect(lines[0]?.['pausedUntil']).toBe(new Date(START + HOUR_MS).toISOString());
  });

  it('an absurd Retry-After (a year, as seconds) cannot shut the host for more than an hour', async () => {
    const { client } = build([tooMany(String(365 * 24 * 3600))]);
    const error = (await failureOf(
      client.getJson(CONGRESS_URL, anySchema),
    )) as HttpRetryExhaustedError;
    expect(error.hostPausedUntil).toBe(new Date(START + HOUR_MS).toISOString());
  });

  it.each([
    [429, 'Too Many Requests'],
    [503, 'Service Unavailable'],
  ])('HTTP %i beyond the cap pauses the host', async (status) => {
    const { client } = build([respond(status, 'x', { 'retry-after': '600' })]);
    const error = (await failureOf(
      client.getJson(CONGRESS_URL, anySchema),
    )) as HttpRetryExhaustedError;
    expect(error.hostPausedUntil).toBe(new Date(START + 600_000).toISOString());
    const next = await failureOf(client.getJson(CONGRESS_URL, anySchema));
    expect(next).toBeInstanceOf(HttpHostPausedError);
  });

  it.each([408, 425, 500, 502, 504])(
    'HTTP %i beyond the cap gives up without pausing the host (hostPausedUntil null)',
    async (status) => {
      const { client, calls } = build([respond(status, 'x', { 'retry-after': '600' }), ok()]);
      const error = (await failureOf(
        client.getJson(CONGRESS_URL, anySchema),
      )) as HttpRetryExhaustedError;
      expect(error.reason).toBe('retry-after-exceeds-cap');
      expect(error.hostPausedUntil).toBeNull();
      const settled = settle(client.getJson(CONGRESS_URL, anySchema));
      await vi.runAllTimersAsync();
      expect(successOf(fulfilledValue(await settled)).meta.attempts).toBe(1);
      expect(offsets(calls)).toEqual([0, 0]);
    },
  );

  it('a request during the pause fails at once: HttpHostPausedError, nothing sent, no sleep', async () => {
    const { client, calls, sleeps } = build([tooMany('3600')]);
    await failureOf(client.getJson(CONGRESS_URL, anySchema));
    vi.setSystemTime(START + 5_000);
    const error = await failureOf(client.getJson(CONGRESS_URL, anySchema));
    expect(error).toBeInstanceOf(HttpHostPausedError);
    const paused = error as HttpHostPausedError;
    expect(paused.code).toBe('HTTP_HOST_PAUSED');
    expect(paused.host).toBe('api.congress.gov');
    expect(paused.endpoint).toBe(CONGRESS_ENDPOINT);
    expect(paused.pausedUntil).toBe(new Date(START + HOUR_MS).toISOString());
    expect(paused.attempts).toEqual([]);
    expect(calls).toHaveLength(1);
    expect(sleeps).toEqual([]);
  });

  it('fail-fast applies only while more than 120 s of the pause remain (boundary to the millisecond)', async () => {
    const { client, calls } = build([tooMany('3600'), ok(), ok()]);
    await failureOf(client.getJson(CONGRESS_URL, anySchema));
    const pauseEnd = START + HOUR_MS;

    vi.setSystemTime(pauseEnd - 120_001);
    expect(await failureOf(client.getJson(CONGRESS_URL, anySchema))).toBeInstanceOf(
      HttpHostPausedError,
    );
    expect(calls).toHaveLength(1);

    vi.setSystemTime(pauseEnd - 120_000);
    const waits = settle(client.getJson(CONGRESS_URL, anySchema));
    await vi.advanceTimersByTimeAsync(119_999);
    expect(calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(successOf(fulfilledValue(await waits)).meta.attempts).toBe(1);
    expect(calls[1]?.at).toBe(pauseEnd);
  });

  it('the pause ends with exactly one probe, the rest following at the bucket spacing', async () => {
    const { client, calls } = build([tooMany('3600'), ok(), ok(), ok(), ok()]);
    await failureOf(client.getJson(CONGRESS_URL, anySchema));
    const pauseEnd = START + HOUR_MS;
    vi.setSystemTime(pauseEnd - 100_000);
    const callers = [0, 1, 2, 3].map(() => settle(client.getJson(CONGRESS_URL, anySchema)));
    await vi.advanceTimersByTimeAsync(100_000 + 5_000);
    await Promise.all(callers);
    const sent = calls.slice(1).map((call) => call.at - pauseEnd);
    expect(sent[0]).toBe(0);
    // Congress.gov spacing is 720 ms; never two at the same instant.
    for (let index = 1; index < sent.length; index += 1) {
      expect((sent[index] ?? 0) - (sent[index - 1] ?? 0)).toBeGreaterThanOrEqual(719);
    }
    expect(sent).toHaveLength(4);
  });

  it('a probe that is throttled again pauses the host again and releases the caller queued behind it', async () => {
    const { client, calls } = build([tooMany('3600'), tooMany('3600'), ok()]);
    await failureOf(client.getJson(CONGRESS_URL, anySchema));
    const firstPauseEnd = START + HOUR_MS;
    vi.setSystemTime(firstPauseEnd - 100_000);
    const probe = settle(client.getJson(CONGRESS_URL, anySchema));
    const queued = settle(client.getJson(CONGRESS_URL, anySchema));
    await vi.advanceTimersByTimeAsync(100_000);
    const probeError = rejectionOf(await probe) as HttpRetryExhaustedError;
    expect(probeError.hostPausedUntil).toBe(new Date(firstPauseEnd + HOUR_MS).toISOString());
    const queuedError = rejectionOf(await queued);
    expect(queuedError).toBeInstanceOf(HttpHostPausedError);
    expect((queuedError as HttpHostPausedError).pausedUntil).toBe(
      new Date(firstPauseEnd + HOUR_MS).toISOString(),
    );
    expect(calls).toHaveLength(2);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('a retry that meets a long pause set by a concurrent request fails with the attempts it already made', async () => {
    const slow = vi.fn<FetchFunction>();
    let call = 0;
    slow.mockImplementation(() => {
      call += 1;
      if (call === 1) {
        return Promise.resolve(new Response('down', { status: 503 }));
      }
      return Promise.resolve(
        new Response('slow', { status: 429, headers: { 'retry-after': '3600' } }),
      );
    });
    const recording = sleepRecordingClock();
    const client = createHttpClient({
      fetch: slow,
      clock: recording.clock,
      random: () => 0.5,
      hosts: { 'api.congress.gov': { rateLimit: perSecond(100, 5) } },
    });
    const first = settle(client.getJson(CONGRESS_URL, anySchema));
    const second = settle(client.getJson(CONGRESS_URL, anySchema));
    await vi.advanceTimersByTimeAsync(10_000);
    const secondError = rejectionOf(await second) as HttpRetryExhaustedError;
    expect(secondError.hostPausedUntil).not.toBeNull();
    const firstError = rejectionOf(await first);
    expect(firstError).toBeInstanceOf(HttpHostPausedError);
    expect((firstError as HttpHostPausedError).attempts).toHaveLength(1);
    expect((firstError as HttpHostPausedError).attempts[0]?.outcome).toMatchObject({
      kind: 'status',
      status: 503,
    });
  });
});

describe('AC1 attack (a): a long pause starting while callers are queued in the limiter', () => {
  /** A fetch whose first answer arrives `firstAfterMs` late; later ones answer at once. */
  function lateFirstAnswer(
    firstAfterMs: number,
    first: () => Response,
  ): {
    readonly fetch: FetchFunction;
    readonly urls: string[];
  } {
    const urls: string[] = [];
    const fetch: FetchFunction = (url) => {
      urls.push(url.href);
      if (urls.length === 1) {
        return new Promise<Response>((resolve) => {
          setTimeout(() => resolve(first()), firstAfterMs);
        });
      }
      return Promise.resolve(
        new Response(CONGRESS_MEMBER_LIST_JSON, {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      );
    };
    return { fetch, urls };
  }

  it('releases every queued caller with HttpHostPausedError; nothing more is sent; other hosts proceed', async () => {
    const fake = lateFirstAnswer(
      50,
      () => new Response('x', { status: 429, headers: { 'retry-after': '3600' } }),
    );
    const senateCalls: number[] = [];
    const fetch: FetchFunction = (url, init) => {
      if (url.hostname === 'www.senate.gov') {
        senateCalls.push(Date.now() - START);
        return Promise.resolve(
          new Response('<a/>', { status: 200, headers: { 'content-type': 'application/xml' } }),
        );
      }
      return fake.fetch(url, init);
    };
    const recording = sleepRecordingClock();
    const client = createHttpClient({
      fetch,
      clock: recording.clock,
      random: () => 0,
      hosts: {
        'api.congress.gov': { rateLimit: perSecond(10, 1) },
        'www.senate.gov': { rateLimit: perSecond(10, 1) },
      },
    });
    const congressCallers = [0, 1, 2, 3, 4].map(() =>
      settle(client.getJson(CONGRESS_URL, anySchema)),
    );
    const senateCallers = [0, 1, 2].map(() => settle(client.getText(SENATE_URL)));
    await vi.advanceTimersByTimeAsync(49);
    expect(fake.urls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    const results = await Promise.all(congressCallers);
    expect(results[0]?.status).toBe('rejected');
    expect(rejectionOf(results[0] as never)).toBeInstanceOf(HttpRetryExhaustedError);
    for (const released of results.slice(1)) {
      const error = rejectionOf(released);
      expect(error).toBeInstanceOf(HttpHostPausedError);
      expect((error as HttpHostPausedError).pausedUntil).toBe(
        new Date(START + 50 + HOUR_MS).toISOString(),
      );
      expect((error as HttpHostPausedError).attempts).toEqual([]);
    }
    // Released at the instant the pause was set, not when their slots would have come due.
    expect(Date.now() - START).toBe(50);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(fake.urls).toHaveLength(1);
    // The other host: all three requests went out at its own spacing, unaffected.
    for (const result of await Promise.all(senateCallers)) {
      expect(result.status).toBe('fulfilled');
    }
    expect(senateCalls).toEqual([0, 100, 200]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('on a budgeted host the queued callers keep the slot they took, and no further slot is taken', async () => {
    const fake = lateFirstAnswer(
      50,
      () => new Response('x', { status: 429, headers: { 'retry-after': '3600' } }),
    );
    const usages: DailyBudgetUsage[] = [];
    const recording = sleepRecordingClock();
    const client = createHttpClient({
      fetch: fake.fetch,
      clock: recording.clock,
      random: () => 0,
      hosts: { 'v3.openstates.org': { rateLimit: perSecond(10, 1) } },
      dailyBudgets: { 'v3.openstates.org': { onConsumed: (usage) => void usages.push(usage) } },
    });
    const callers = [0, 1, 2, 3, 4].map(() => settle(client.getJson(OPENSTATES_URL, anySchema)));
    await vi.advanceTimersByTimeAsync(50);
    const results = await Promise.all(callers);
    expect(results.filter((result) => result.status === 'rejected')).toHaveLength(5);
    expect(usages.map((usage) => usage.used)).toEqual([1, 2, 3, 4, 5]);
    expect(client.budgetUsage('v3.openstates.org')?.used).toBe(5);
    // A later request fails before the budget: unchanged count, no onConsumed.
    const later = await failureOf(client.getJson(OPENSTATES_URL, anySchema));
    expect(later).toBeInstanceOf(HttpHostPausedError);
    expect(usages).toHaveLength(5);
    expect(client.budgetUsage('v3.openstates.org')?.used).toBe(5);
    expect(fake.urls).toHaveLength(1);
  });

  it('a caller whose own signal aborts while queued is HttpAbortedError, not HttpHostPausedError, and its token returns', async () => {
    const fake = lateFirstAnswer(
      50,
      () => new Response('x', { status: 429, headers: { 'retry-after': '30' } }),
    );
    const recording = sleepRecordingClock();
    const client = createHttpClient({
      fetch: fake.fetch,
      clock: recording.clock,
      random: () => 0,
      hosts: { 'api.congress.gov': { rateLimit: perSecond(10, 1) } },
    });
    const controller = new AbortController();
    const first = settle(client.getJson(CONGRESS_URL, anySchema));
    const aborted = settle(client.getJson(CONGRESS_URL, anySchema, { signal: controller.signal }));
    await vi.advanceTimersByTimeAsync(10);
    controller.abort(new Error('Ctrl-C'));
    const abortedError = rejectionOf(await aborted);
    expect((abortedError as { code?: string }).code).toBe('HTTP_ABORTED');
    await vi.advanceTimersByTimeAsync(60_000);
    // 429 with Retry-After 30 (within the cap): the first request retried and succeeded.
    expect((await first).status).toBe('fulfilled');
  });

  it('when maxHostPauseMs equals the cap, queued callers wait the pause out instead of being released', async () => {
    const fake = lateFirstAnswer(
      50,
      () => new Response('x', { status: 429, headers: { 'retry-after': '3600' } }),
    );
    const recording = sleepRecordingClock();
    const client = createHttpClient({
      fetch: fake.fetch,
      clock: recording.clock,
      random: () => 0,
      hosts: {
        'api.congress.gov': {
          rateLimit: perSecond(10, 1),
          retry: { ...DEFAULT_RETRY_POLICY, maxHostPauseMs: DEFAULT_RETRY_POLICY.maxRetryAfterMs },
        },
      },
    });
    const first = settle(client.getJson(CONGRESS_URL, anySchema));
    const queued = settle(client.getJson(CONGRESS_URL, anySchema));
    await vi.advanceTimersByTimeAsync(50);
    const firstError = rejectionOf(await first) as HttpRetryExhaustedError;
    expect(firstError.hostPausedUntil).toBe(new Date(START + 50 + 120_000).toISOString());
    await vi.advanceTimersByTimeAsync(121_000);
    expect((await queued).status).toBe('fulfilled');
    expect(fake.urls).toHaveLength(2);
  });
});

describe('AC2: the 429 floor', () => {
  it('a 429 without Retry-After waits at least the 1 s floor even when jitter is 0', async () => {
    const { client, calls, sleeps } = build([tooMany(), ok()], { random: () => 0 });
    const settled = settle(client.getJson(CONGRESS_URL, anySchema));
    await vi.runAllTimersAsync();
    expect(successOf(fulfilledValue(await settled)).meta.attempts).toBe(2);
    expect(sleeps).toEqual([1_000]);
    expect(offsets(calls)).toEqual([0, 1_000]);
  });

  it('jitter above the floor is kept (attempt 3, random just under 1)', async () => {
    const { client, sleeps } = build([tooMany(), tooMany(), tooMany(), ok()], {
      random: () => 0.99,
    });
    const settled = settle(client.getJson(CONGRESS_URL, anySchema));
    await vi.runAllTimersAsync();
    await settled;
    expect(sleeps).toHaveLength(3);
    for (const slept of sleeps) {
      expect(slept).toBeGreaterThanOrEqual(1_000);
    }
    expect(Math.max(...sleeps)).toBeGreaterThan(1_000);
  });

  it('the floor holds the whole host: a concurrent request is also not sent before it', async () => {
    const { client, calls } = build([tooMany(), ok(), ok()], { random: () => 0 });
    const first = settle(client.getJson(CONGRESS_URL, anySchema));
    await vi.advanceTimersByTimeAsync(100);
    const second = settle(client.getJson(CONGRESS_URL, anySchema));
    await vi.advanceTimersByTimeAsync(10_000);
    await Promise.all([first, second]);
    expect(offsets(calls)[0]).toBe(0);
    for (const offset of offsets(calls).slice(1)) {
      expect(offset).toBeGreaterThanOrEqual(1_000);
    }
  });

  it('Retry-After: 0 and a past HTTP-date are the server answer: no floor', async () => {
    for (const header of ['0', new Date(START - 60_000).toUTCString()]) {
      const { client, calls, sleeps } = build([tooMany(header), ok()]);
      const settled = settle(client.getJson(CONGRESS_URL, anySchema));
      await vi.runAllTimersAsync();
      await settled;
      expect(sleeps).toEqual([0]);
      expect(offsets(calls)).toEqual([0, 0]);
      vi.setSystemTime(START);
    }
  });

  it.each(['soon-ish, please try again', '1.5', '-3', '', 'Tuesday'])(
    'a malformed Retry-After (%j) gets the floor',
    async (header) => {
      const { client, sleeps } = build([tooMany(header), ok()]);
      const settled = settle(client.getJson(CONGRESS_URL, anySchema));
      await vi.runAllTimersAsync();
      await settled;
      expect(sleeps).toEqual([1_000]);
    },
  );

  it('a 503 without Retry-After has no floor (only throttling does)', async () => {
    const { client, sleeps } = build([unavailable(), ok()], { random: () => 0 });
    const settled = settle(client.getJson(CONGRESS_URL, anySchema));
    await vi.runAllTimersAsync();
    await settled;
    expect(sleeps).toEqual([0]);
  });

  it('the floor is per host: an override on one host does not touch another', async () => {
    const hosts = {
      'api.congress.gov': {
        retry: { ...DEFAULT_RETRY_POLICY, throttleRetryFloorMs: 5_000 },
      },
    };
    const congress = build([tooMany(), ok()], { hosts });
    const settledCongress = settle(congress.client.getJson(CONGRESS_URL, anySchema));
    await vi.runAllTimersAsync();
    await settledCongress;
    expect(congress.sleeps).toEqual([5_000]);

    const senate = build([tooMany(), respond(200, '<a/>', { 'content-type': 'application/xml' })], {
      hosts,
    });
    const settledSenate = settle(senate.client.getText(SENATE_URL));
    await vi.runAllTimersAsync();
    await settledSenate;
    expect(senate.sleeps).toEqual([1_000]);
  });

  it('every known host ships the 1 s floor and the 1 h pause cap (no host overrides them)', () => {
    for (const [host, policy] of Object.entries(DEFAULT_HOST_POLICIES)) {
      expect(policy.retry.throttleRetryFloorMs, host).toBe(1_000);
      expect(policy.retry.maxHostPauseMs, host).toBe(HOUR_MS);
    }
  });

  it('invalid floors and pause caps are rejected when the client is created', () => {
    const create = (retry: Partial<typeof DEFAULT_RETRY_POLICY>): unknown =>
      createHttpClient({
        hosts: { 'api.congress.gov': { retry: { ...DEFAULT_RETRY_POLICY, ...retry } } },
      });
    expect(() => create({ throttleRetryFloorMs: -1 })).toThrow(RangeError);
    expect(() => create({ throttleRetryFloorMs: 120_001 })).toThrow(RangeError);
    expect(() => create({ throttleRetryFloorMs: Number.NaN })).toThrow(RangeError);
    expect(() => create({ maxHostPauseMs: 119_999 })).toThrow(RangeError);
    expect(() => create({ maxHostPauseMs: 2_147_483_648 })).toThrow(RangeError);
    expect(() => create({ throttleRetryFloorMs: 0 })).not.toThrow();
    expect(() => create({ throttleRetryFloorMs: 120_000, maxHostPauseMs: 120_000 })).not.toThrow();
  });
});

describe('AC1 further attacks', () => {
  it('a shorter over-cap Retry-After never shortens a pause already in force; hostPausedUntil reports the longer one', async () => {
    const { client } = build([tooMany('3600'), tooMany('200')], {
      hosts: { 'api.congress.gov': { rateLimit: perSecond(100, 5) } },
    });
    const first = (await failureOf(
      client.getJson(CONGRESS_URL, anySchema),
    )) as HttpRetryExhaustedError;
    expect(first.hostPausedUntil).toBe(new Date(START + HOUR_MS).toISOString());
    // Jump close enough that the request is allowed through: the 200 s answer must not lower the pause.
    vi.setSystemTime(START + HOUR_MS - 100_000);
    const probe = settle(client.getJson(CONGRESS_URL, anySchema));
    await vi.advanceTimersByTimeAsync(100_000);
    const second = rejectionOf(await probe) as HttpRetryExhaustedError;
    // The probe was answered at pause end with a 200 s Retry-After: a fresh pause from then.
    expect(second.hostPausedUntil).toBe(new Date(START + HOUR_MS + 200_000).toISOString());
  });

  it('a long pause that starts while a queued caller is still waiting for its budget write fails that caller after the write, slot kept', async () => {
    const usages: DailyBudgetUsage[] = [];
    let call = 0;
    const fetch: FetchFunction = () => {
      call += 1;
      return new Promise<Response>((resolve) => {
        setTimeout(
          () => resolve(new Response('x', { status: 429, headers: { 'retry-after': '3600' } })),
          50,
        );
      });
    };
    const client = createHttpClient({
      fetch,
      clock: sleepRecordingClock().clock,
      random: () => 0,
      hosts: { 'v3.openstates.org': { rateLimit: perSecond(100, 5) } },
      dailyBudgets: {
        'v3.openstates.org': {
          onConsumed: (usage) => {
            usages.push(usage);
            // The second and third writes are slow (a stalled database): they finish after the 429.
            return usages.length === 1
              ? undefined
              : new Promise<void>((resolve) => setTimeout(resolve, 100));
          },
        },
      },
    });
    const callers = [0, 1, 2].map(() => settle(client.getJson(OPENSTATES_URL, anySchema)));
    await vi.advanceTimersByTimeAsync(200);
    const results = await Promise.all(callers);
    expect(call).toBe(1);
    expect(rejectionOf(results[0] as never)).toBeInstanceOf(HttpRetryExhaustedError);
    expect(rejectionOf(results[1] as never)).toBeInstanceOf(HttpHostPausedError);
    expect(rejectionOf(results[2] as never)).toBeInstanceOf(HttpHostPausedError);
    expect(client.budgetUsage('v3.openstates.org')?.used).toBe(3);
  });

  it('a request with maxAttempts 1 that meets an over-cap Retry-After still pauses the host', async () => {
    const { client, calls } = build([tooMany('600')]);
    const error = (await failureOf(
      client.getJson(CONGRESS_URL, anySchema, { maxAttempts: 1 }),
    )) as HttpRetryExhaustedError;
    expect(error.hostPausedUntil).toBe(new Date(START + 600_000).toISOString());
    expect(await failureOf(client.getJson(CONGRESS_URL, anySchema))).toBeInstanceOf(
      HttpHostPausedError,
    );
    expect(calls).toHaveLength(1);
  });

  it('a pause on one host leaves another host usable, with its own limiter', async () => {
    const fake = scriptedFetch([
      tooMany('3600'),
      respond(200, '<a/>', { 'content-type': 'application/xml' }),
    ]);
    const client = createHttpClient({
      fetch: fake.fetch,
      clock: sleepRecordingClock().clock,
      random: () => 0,
    });
    await failureOf(client.getJson(CONGRESS_URL, anySchema));
    const senate = settle(client.getText(SENATE_URL));
    await vi.advanceTimersByTimeAsync(0);
    expect((await senate).status).toBe('fulfilled');
  });

  it('the pause error never changes into a retryable state: a caller that catches it and retries before the end is refused again', async () => {
    const { client, calls } = build([tooMany('3600')]);
    await failureOf(client.getJson(CONGRESS_URL, anySchema));
    for (let attempt = 0; attempt < 5; attempt += 1) {
      vi.setSystemTime(START + 1_000 * (attempt + 1));
      expect(await failureOf(client.getJson(CONGRESS_URL, anySchema))).toBeInstanceOf(
        HttpHostPausedError,
      );
    }
    expect(calls).toHaveLength(1);
  });
});
