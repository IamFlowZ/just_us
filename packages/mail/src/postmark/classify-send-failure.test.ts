/** Every row of the table in M4-02 §3.3. Statuses and codes are synthetic, from the documented lists. */
import {
  type HttpAttemptOutcome,
  HttpHostPausedError,
  type HttpMiss,
  type HttpResponseMeta,
  HttpRetryExhaustedError,
  HttpSchemaMismatchError,
  HttpStatusError,
} from '@just-us/shared';
import { describe, expect, it } from 'vitest';
import { classifySendFailure, isPostmarkSendError } from './classify-send-failure.js';

const ENDPOINT = 'POST https://api.postmarkapp.com/email';
const META: HttpResponseMeta = {
  endpoint: ENDPOINT,
  status: 200,
  headers: {},
  fetchedAt: '2026-12-28T12:00:00.000Z',
  bodySha256: null,
  bodyBytes: 0,
  attempts: 1,
  totalDurationMs: 1,
};

const exhausted = (outcome: HttpAttemptOutcome): HttpRetryExhaustedError =>
  new HttpRetryExhaustedError({
    endpoint: ENDPOINT,
    reason: 'max-attempts',
    attempts: [
      { attempt: 1, startedAt: META.fetchedAt, durationMs: 1, outcome, delayBeforeNextMs: null },
    ],
  });
const lastStatus = (status: number): HttpRetryExhaustedError =>
  exhausted({ kind: 'status', status, retryAfterMs: null });
const network = (errorCode: string | null): HttpRetryExhaustedError =>
  exhausted({ kind: 'network', errorName: 'TypeError', errorCode, message: 'fetch failed' });
const rejected = (status: number, errorCode: number) =>
  classifySendFailure({ kind: 'rejected', status, errorCode });
const thrown = (
  error: HttpRetryExhaustedError | HttpHostPausedError | HttpSchemaMismatchError | HttpStatusError,
) => classifySendFailure({ kind: 'error', error });

describe('classifySendFailure', () => {
  it('422 with code 406: the recipient is suppressed', () => {
    expect(rejected(422, 406)).toEqual({ kind: 'recipient-suppressed' });
  });

  it('422 with code 300: the message is rejected', () => {
    expect(rejected(422, 300)).toEqual({ kind: 'message-rejected', providerCode: 300 });
  });

  it.each([
    [401, 10],
    [422, 402],
    [422, 412],
    [422, 413],
    [422, 1235],
    [422, 99_999],
    [403, 1480],
    // The codes mean what they mean only with a 422.
    [400, 406],
    [400, 300],
  ])('%i with code %i: an account problem', (status, errorCode) => {
    expect(rejected(status, errorCode)).toEqual({
      kind: 'account-problem',
      providerCode: errorCode,
    });
  });

  it('a 4xx whose body does not parse: an account problem without a code', () => {
    const error = new HttpStatusError({
      endpoint: ENDPOINT,
      status: 413,
      headers: {},
      bodyPreview: '',
    });
    expect(thrown(error)).toEqual({ kind: 'account-problem', providerCode: null });
  });

  it('an unusual 5xx (501, 520): ambiguous', () => {
    expect(rejected(501, 101)).toEqual({ kind: 'ambiguous', reason: 'server-error' });
    const error = new HttpStatusError({
      endpoint: ENDPOINT,
      status: 520,
      headers: {},
      bodyPreview: '',
    });
    expect(thrown(error)).toEqual({ kind: 'ambiguous', reason: 'server-error' });
  });

  it.each([
    [429, { kind: 'not-accepted', reason: 'throttled' }],
    [503, { kind: 'not-accepted', reason: 'maintenance' }],
    [408, { kind: 'ambiguous', reason: 'server-error' }],
    [425, { kind: 'ambiguous', reason: 'server-error' }],
    [500, { kind: 'ambiguous', reason: 'server-error' }],
    [502, { kind: 'ambiguous', reason: 'server-error' }],
    [504, { kind: 'ambiguous', reason: 'server-error' }],
  ])('%i', (status, failure) => {
    expect(thrown(lastStatus(status))).toEqual(failure);
  });

  it.each(['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'UND_ERR_CONNECT_TIMEOUT'])(
    '%s: nothing was sent',
    (code) => {
      expect(thrown(network(code))).toEqual({ kind: 'not-accepted', reason: 'unreachable' });
    },
  );

  it.each(['ECONNRESET', 'EPIPE', 'ETIMEDOUT', 'UND_ERR_SOCKET', null])(
    'any other network error (%s): ambiguous',
    (code) => {
      expect(thrown(network(code))).toEqual({ kind: 'ambiguous', reason: 'connection-lost' });
    },
  );

  it('our timeout: ambiguous', () => {
    expect(thrown(exhausted({ kind: 'timeout', timeoutMs: 15_000 }))).toEqual({
      kind: 'ambiguous',
      reason: 'timeout',
    });
  });

  it('a paused host: not accepted', () => {
    const error = new HttpHostPausedError({
      host: 'api.postmarkapp.com',
      endpoint: ENDPOINT,
      pausedUntil: META.fetchedAt,
      attempts: [],
    });
    expect(thrown(error)).toEqual({ kind: 'not-accepted', reason: 'paused' });
  });

  it('a 200 we cannot read: ambiguous', () => {
    const mismatch = new HttpSchemaMismatchError({
      endpoint: ENDPOINT,
      schemaError: { issues: [] },
    });
    const notJson: HttpMiss = {
      kind: 'unexpected-content',
      expected: 'json',
      contentType: 'text/html',
      bodyPreview: '',
      meta: META,
    };
    const unreadable = { kind: 'ambiguous', reason: 'unreadable-reply' };
    expect(thrown(mismatch)).toEqual(unreadable);
    expect(classifySendFailure({ kind: 'miss', miss: notJson })).toEqual(unreadable);
  });

  it.each([
    ['a 404', 'status', 404],
    ['a redirect', 'redirect', 302],
  ] as const)('%s: an account problem', (_name, reason, status) => {
    const miss: HttpMiss = {
      kind: 'not-found',
      reason,
      location: null,
      meta: { ...META, status },
    };
    expect(classifySendFailure({ kind: 'miss', miss })).toEqual({
      kind: 'account-problem',
      providerCode: null,
    });
  });

  it('knows its own errors and leaves a bug alone', () => {
    expect(isPostmarkSendError(lastStatus(500))).toBe(true);
    expect(isPostmarkSendError(new TypeError('bug'))).toBe(false);
  });
});
