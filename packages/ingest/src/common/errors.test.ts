import { DuplicateKeyInBatchError } from '@just-us/db';
import {
  HttpAbortedError,
  HttpFixtureMissingError,
  HttpMissError,
  type HttpResponseMeta,
  HttpRetryExhaustedError,
  HttpSchemaMismatchError,
  HttpStatusError,
} from '@just-us/shared';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  classifyItemError,
  describeErrorForRun,
  hasIntegrityViolationCause,
  INGEST_ERROR_CODES,
  IngestAlreadyRunningError,
  InvalidIngestArgumentError,
  MissingApiKeyError,
  NoTrackedMembersError,
  SourceDataError,
  SourceUnavailableError,
} from './errors.js';

const ENDPOINT = 'GET https://api.congress.gov/v3/bill/119/hr/1';
const META: HttpResponseMeta = {
  endpoint: ENDPOINT,
  status: 404,
  headers: {},
  fetchedAt: '2026-09-26T12:00:00.000Z',
  bodySha256: null,
  bodyBytes: 0,
  attempts: 1,
  totalDurationMs: 1,
};

function statusError(status: number): HttpStatusError {
  return new HttpStatusError({ endpoint: ENDPOINT, status, headers: {}, bodyPreview: '' });
}

function pgError(code: string): Error {
  return Object.assign(new Error('duplicate key value violates unique constraint'), { code });
}

describe('classifyItemError', () => {
  it.each([
    [
      'retries exhausted',
      new HttpRetryExhaustedError({ endpoint: ENDPOINT, reason: 'max-attempts', attempts: [] }),
      'transport',
    ],
    ['401', statusError(401), 'fatal'],
    ['403', statusError(403), 'fatal'],
    ['aborted', new HttpAbortedError({ endpoint: ENDPOINT }), 'fatal'],
    ['400', statusError(400), 'item'],
    ['422', statusError(422), 'item'],
    [
      'a miss',
      new HttpMissError({ kind: 'not-found', reason: 'status', location: null, meta: META }),
      'item',
    ],
    [
      'schema mismatch',
      new HttpSchemaMismatchError({
        endpoint: ENDPOINT,
        schemaError: z.object({ a: z.string() }).safeParse({}).error ?? new z.ZodError([]),
      }),
      'item',
    ],
    [
      'source data',
      new SourceDataError({
        source: 'congress.gov',
        entity: 'bill',
        key: '119-hr-1',
        problem: 'x',
      }),
      'item',
    ],
    ['duplicate key in batch', new DuplicateKeyInBatchError('bills', ['a']), 'item'],
    ['a unique violation', pgError('23505'), 'item'],
    [
      'a wrapped foreign-key violation',
      new Error('Failed query', { cause: pgError('23503') }),
      'item',
    ],
    ['a lost connection', pgError('57P01'), 'fatal'],
    ['a node socket error', Object.assign(new Error('reset'), { code: 'ECONNRESET' }), 'fatal'],
    ['a TypeError', new TypeError('x is undefined'), 'fatal'],
    [
      'a missing fixture',
      new HttpFixtureMissingError({ method: 'GET', url: 'https://x', file: 'f' }),
      'fatal',
    ],
    ['a thrown string', 'boom', 'fatal'],
    [
      'the breaker',
      new SourceUnavailableError({ consecutiveFailures: 5, lastItemKey: 'k', cause: null }),
      'fatal',
    ],
  ])('%s → %s', (_label, error, expected) => {
    expect(classifyItemError(error)).toBe(expected);
  });
});

describe('hasIntegrityViolationCause', () => {
  it('follows the cause chain and stops at cycles', () => {
    const cyclic = new Error('outer');
    const inner = new Error('inner', { cause: cyclic });
    Object.defineProperty(cyclic, 'cause', { value: inner });
    expect(hasIntegrityViolationCause(cyclic)).toBe(false);
    expect(
      hasIntegrityViolationCause(
        new Error('a', { cause: new Error('b', { cause: pgError('23514') }) }),
      ),
    ).toBe(true);
  });
});

describe('error classes', () => {
  it('InvalidIngestArgumentError lists every issue', () => {
    const error = new InvalidIngestArgumentError([
      { option: '--since', problem: 'must not be in the future' },
      { option: '--only', problem: 'must be one of members, bills, votes' },
    ]);
    expect(error.code).toBe(INGEST_ERROR_CODES.INGEST_INVALID_ARGUMENT);
    expect(error.message).toContain('2 problems');
    expect(error.message).toContain('--since: must not be in the future');
    expect(error.issues).toHaveLength(2);
    expect(Object.isFrozen(error.issues)).toBe(true);
  });

  it('SourceDataError formats source, entity and key', () => {
    const error = new SourceDataError({
      source: 'congress.gov',
      entity: 'bill-text',
      key: '119-hr-1234',
      problem: 'text format URL names BILLS-119hr1235ih',
      context: { invariant: 'mismatch' },
    });
    expect(error.message).toBe(
      'congress.gov bill-text 119-hr-1234: text format URL names BILLS-119hr1235ih',
    );
    expect(error.context).toMatchObject({
      source: 'congress.gov',
      entity: 'bill-text',
      invariant: 'mismatch',
    });
  });

  it('the other classes carry their codes and fields', () => {
    expect(new MissingApiKeyError('CONGRESS_API_KEY').code).toBe('INGEST_MISSING_API_KEY');
    expect(new IngestAlreadyRunningError(7).lockKey).toBe(7);
    expect(new NoTrackedMembersError(119).message).toContain('--only members');
    const breaker = new SourceUnavailableError({
      consecutiveFailures: 5,
      lastItemKey: '119-hr-1',
      cause: new Error('x'),
    });
    expect(breaker.consecutiveFailures).toBe(5);
    expect(breaker.cause).toBeInstanceOf(Error);
  });
});

describe('describeErrorForRun', () => {
  it('prefixes the code, or the name when there is none', () => {
    expect(describeErrorForRun(new NoTrackedMembersError(119))).toMatch(
      /^INGEST_NO_TRACKED_MEMBERS: /,
    );
    expect(describeErrorForRun(new TypeError('bad'))).toBe('TypeError: bad');
    expect(describeErrorForRun('boom')).toBe('non-error: boom');
  });
});
