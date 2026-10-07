import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { isJustUsError } from '../errors/just-us-error.js';
import {
  HttpAbortedError,
  type HttpAttempt,
  HttpDailyBudgetExhaustedError,
  HttpFixtureMissingError,
  HttpHostPausedError,
  HttpMissError,
  HttpRetryExhaustedError,
  HttpSchemaMismatchError,
  HttpStatusError,
} from './http-errors.js';
import type { HttpMiss, HttpResponseMeta } from './http-types.js';

const MENU_ENDPOINT =
  'GET https://www.senate.gov/legislative/LIS/roll_call_lists/vote_menu_119_2.xml';

const META: HttpResponseMeta = {
  endpoint: MENU_ENDPOINT,
  status: 301,
  headers: { location: 'https://www.senate.gov/legislative/roll-call-vote-not-available.htm' },
  fetchedAt: '2026-09-27T12:00:00.000Z',
  bodySha256: null,
  bodyBytes: 0,
  attempts: 1,
  totalDurationMs: 12,
};

function attempt(number: number, delayBeforeNextMs: number | null): HttpAttempt {
  return {
    attempt: number,
    startedAt: '2026-09-27T12:00:00.000Z',
    durationMs: 40,
    outcome: { kind: 'status', status: 503, retryAfterMs: 30_000 },
    delayBeforeNextMs,
  };
}

describe('HttpRetryExhaustedError', () => {
  it('names the endpoint, attempt count, reason and last outcome, and carries the history', () => {
    const attempts = [attempt(1, 30_000), attempt(2, 30_000), attempt(3, 30_000), attempt(4, null)];
    const error = new HttpRetryExhaustedError({
      endpoint: MENU_ENDPOINT,
      reason: 'max-attempts',
      attempts,
    });
    expect(error.message).toBe(
      `${MENU_ENDPOINT} failed after 4 attempts (max-attempts); last: HTTP 503, Retry-After 30000 ms`,
    );
    expect(error.name).toBe('HttpRetryExhaustedError');
    expect(error.code).toBe('HTTP_RETRY_EXHAUSTED');
    expect(error.attempts).toEqual(attempts);
    expect(error.context).toEqual({
      endpoint: MENU_ENDPOINT,
      reason: 'max-attempts',
      attempts,
      hostPausedUntil: null,
    });
    expect(Object.isFrozen(error.attempts)).toBe(true);
  });

  it('defaults hostPausedUntil to null and adds the pause clause only when it is set (M1-12)', () => {
    const congressEndpoint = 'GET https://api.congress.gov/v3/bill/119?format=json';
    const exceeded = {
      ...attempt(1, null),
      outcome: { kind: 'status', status: 429, retryAfterMs: 3_600_000 },
    } as const;
    const withoutPause = new HttpRetryExhaustedError({
      endpoint: congressEndpoint,
      reason: 'retry-after-exceeds-cap',
      attempts: [exceeded],
    });
    expect(withoutPause.hostPausedUntil).toBeNull();
    expect(withoutPause.message).not.toContain('host paused');

    const paused = new HttpRetryExhaustedError({
      endpoint: congressEndpoint,
      reason: 'retry-after-exceeds-cap',
      attempts: [exceeded],
      hostPausedUntil: '2026-10-03T13:00:00.000Z',
    });
    expect(paused.hostPausedUntil).toBe('2026-10-03T13:00:00.000Z');
    expect(paused.message).toBe(
      `${congressEndpoint} failed after 1 attempt (retry-after-exceeds-cap); last: HTTP 429, Retry-After 3600000 ms; host paused until 2026-10-03T13:00:00.000Z`,
    );
    expect(paused.context).toMatchObject({ hostPausedUntil: '2026-10-03T13:00:00.000Z' });
  });

  it('describes network and timeout outcomes', () => {
    const network = new HttpRetryExhaustedError({
      endpoint: MENU_ENDPOINT,
      reason: 'max-attempts',
      attempts: [
        {
          ...attempt(1, null),
          outcome: {
            kind: 'network',
            errorName: 'TypeError',
            errorCode: 'ECONNRESET',
            message: 'fetch failed: read ECONNRESET',
          },
        },
      ],
    });
    expect(network.message).toContain(
      'after 1 attempt (max-attempts); last: network error ECONNRESET (fetch failed: read ECONNRESET)',
    );
    const timeout = new HttpRetryExhaustedError({
      endpoint: MENU_ENDPOINT,
      reason: 'max-attempts',
      attempts: [{ ...attempt(1, null), outcome: { kind: 'timeout', timeoutMs: 30_000 } }],
    });
    expect(timeout.message).toContain('last: timed out after 30000 ms');
  });
});

describe('HttpHostPausedError (M1-12)', () => {
  it('names the host, the endpoint and the pause end, with a frozen, log-safe context', () => {
    const attempts = [attempt(1, null)];
    const error = new HttpHostPausedError({
      host: 'api.congress.gov',
      endpoint: 'GET https://api.congress.gov/v3/bill/119?format=json',
      pausedUntil: '2026-10-03T13:00:00.000Z',
      attempts,
    });
    expect(error.name).toBe('HttpHostPausedError');
    expect(error.code).toBe('HTTP_HOST_PAUSED');
    expect(isJustUsError(error)).toBe(true);
    expect(error.message).toBe(
      'GET https://api.congress.gov/v3/bill/119?format=json was not sent: api.congress.gov is paused by server pushback until 2026-10-03T13:00:00.000Z',
    );
    expect(error.context).toEqual({
      host: 'api.congress.gov',
      endpoint: 'GET https://api.congress.gov/v3/bill/119?format=json',
      pausedUntil: '2026-10-03T13:00:00.000Z',
      attempts,
    });
    expect(Object.isFrozen(error.context)).toBe(true);
    expect(Object.isFrozen(error.attempts)).toBe(true);
    expect(error.attempts).not.toBe(attempts);
    expect(error.attempts).toEqual(attempts);
  });

  it('carries no attempts when nothing went out', () => {
    const error = new HttpHostPausedError({
      host: 'v3.openstates.org',
      endpoint: 'GET https://v3.openstates.org/bills?jurisdiction=Indiana',
      pausedUntil: '2026-10-03T13:00:00.000Z',
      attempts: [],
    });
    expect(error.attempts).toEqual([]);
  });
});

describe('HttpStatusError / HttpAbortedError / HttpDailyBudgetExhaustedError', () => {
  it('carry their fields in the message and log-safe context', () => {
    const status = new HttpStatusError({
      endpoint: 'GET https://v3.openstates.org/jurisdictions',
      status: 403,
      headers: { 'content-type': 'application/json' },
      bodyPreview: '{"detail":"Must provide API Key"}',
    });
    expect(status.message).toBe(
      'GET https://v3.openstates.org/jurisdictions returned HTTP 403: {"detail":"Must provide API Key"}',
    );
    expect(status.context).toMatchObject({
      status: 403,
      bodyPreview: '{"detail":"Must provide API Key"}',
    });
    const aborted = new HttpAbortedError({ endpoint: MENU_ENDPOINT, cause: new Error('SIGINT') });
    expect(aborted.message).toBe(`${MENU_ENDPOINT} was aborted by the caller`);
    expect(aborted.cause).toBeInstanceOf(Error);
    const budget = new HttpDailyBudgetExhaustedError({
      host: 'v3.openstates.org',
      limit: 250,
      used: 250,
      resetsAt: '2026-09-28T00:00:00.000Z',
    });
    expect(budget.message).toBe(
      'Daily request budget for v3.openstates.org is used up (250 of 250); resets at 2026-09-28T00:00:00.000Z',
    );
    for (const error of [status, aborted, budget]) {
      expect(isJustUsError(error)).toBe(true);
      expect(error.name).toBe(error.constructor.name);
    }
  });
});

describe('HttpSchemaMismatchError', () => {
  it('keeps the endpoint, the total count and the first five issues', () => {
    const schema = z.object({ members: z.array(z.object({ bioguideId: z.string() })) });
    const parsed = schema.safeParse({
      members: Array.from({ length: 7 }, () => ({ bioguideId: 1 })),
    });
    if (parsed.success) {
      throw new Error('expected a parse failure');
    }
    const endpoint = 'GET https://api.congress.gov/v3/member/congress/119/IN?format=json';
    const error = new HttpSchemaMismatchError({ endpoint, schemaError: parsed.error });
    expect(error.issueCount).toBe(7);
    expect(error.issues).toHaveLength(5);
    expect(error.issues[0]).toEqual({
      path: 'members[0].bioguideId',
      code: 'invalid_type',
      message: 'Invalid input: expected string, received number',
    });
    expect(error.message).toMatch(
      /^Response from GET https:\/\/api\.congress\.gov\/v3\/member\/congress\/119\/IN\?format=json did not match schema \(7 issues\): members\[0\]\.bioguideId: Invalid input: expected string, received number; /,
    );
    expect(error.message.endsWith('; …')).toBe(true);
  });
});

describe('HttpMissError', () => {
  it('is constructible from every kind of miss', () => {
    const misses: readonly HttpMiss[] = [
      { kind: 'not-modified', meta: { ...META, status: 304, headers: {} } },
      {
        kind: 'not-found',
        reason: 'redirect',
        location: 'https://www.senate.gov/legislative/roll-call-vote-not-available.htm',
        meta: META,
      },
      { kind: 'not-found', reason: 'status', location: null, meta: { ...META, status: 404 } },
      {
        kind: 'unexpected-content',
        expected: 'xml',
        contentType: 'text/html',
        bodyPreview: '<html>',
        meta: { ...META, status: 200 },
      },
    ];
    const messages = misses.map((miss) => {
      const error = new HttpMissError(miss);
      expect(error.code).toBe('HTTP_UNEXPECTED_MISS');
      expect(error.miss).toBe(miss);
      expect(error.endpoint).toBe(MENU_ENDPOINT);
      return error.message;
    });
    expect(messages).toEqual([
      `${MENU_ENDPOINT} was not modified (HTTP 304) where a body was required`,
      `${MENU_ENDPOINT} redirected (HTTP 301) to https://www.senate.gov/legislative/roll-call-vote-not-available.htm; treated as not found`,
      `${MENU_ENDPOINT} was not found (HTTP 404)`,
      `${MENU_ENDPOINT} returned text/html where xml was expected: <html>`,
    ]);
  });
});

describe('HttpFixtureMissingError', () => {
  it('names the method, URL and expected file', () => {
    const error = new HttpFixtureMissingError({
      method: 'GET',
      url: 'https://api.congress.gov/v3/member/congress/119/IN?format=json',
      file: 'fixtures/api-congress-gov-v3-member-congress-119-in.0123456789ab.json',
    });
    expect(error.message).toBe(
      'No recorded fixture for GET https://api.congress.gov/v3/member/congress/119/IN?format=json; expected fixtures/api-congress-gov-v3-member-congress-119-in.0123456789ab.json',
    );
  });
});
