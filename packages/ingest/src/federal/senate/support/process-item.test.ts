import { DuplicateKeyInBatchError, InvalidLoaderArgumentError } from '@just-us/db';
import {
  HttpAbortedError,
  HttpMissError,
  type HttpResponseMeta,
  HttpRetryExhaustedError,
  HttpSchemaMismatchError,
  HttpStatusError,
} from '@just-us/shared';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { createCapturingLogger } from '../testing/database-fixtures.js';
import { NoTrackedMembersError, SourceDataError, SourceUnavailableError } from './ingest-errors.js';
import {
  assertSourceAvailable,
  CONSECUTIVE_TRANSPORT_FAILURES_BEFORE_ABORT,
  classifyItemError,
  type FailedItem,
  processItem,
  trailingTransportFailures,
} from './process-item.js';

const META: HttpResponseMeta = {
  endpoint: 'GET https://www.senate.gov/x.xml',
  status: 301,
  headers: {},
  fetchedAt: '2026-09-27T12:00:00.000Z',
  bodySha256: null,
  bodyBytes: 0,
  attempts: 1,
  totalDurationMs: 1,
};

function retryExhausted(): HttpRetryExhaustedError {
  return new HttpRetryExhaustedError({
    endpoint: META.endpoint,
    reason: 'max-attempts',
    attempts: [],
  });
}

function statusError(status: number): HttpStatusError {
  return new HttpStatusError({ endpoint: META.endpoint, status, headers: {}, bodyPreview: '' });
}

function withSqlState(code: string): Error {
  const pgError = Object.assign(new Error('duplicate key value violates unique constraint'), {
    code,
  });
  return new Error('Failed query: insert …', { cause: pgError });
}

describe('classifyItemError', () => {
  const schemaError = z.object({ a: z.string() }).safeParse({}).error;
  it.each([
    ['HttpRetryExhaustedError', retryExhausted(), 'transport'],
    ['HttpStatusError 401', statusError(401), 'fatal'],
    ['HttpStatusError 403', statusError(403), 'fatal'],
    ['HttpStatusError 400', statusError(400), 'item'],
    ['HttpAbortedError', new HttpAbortedError({ endpoint: META.endpoint }), 'fatal'],
    [
      'HttpMissError',
      new HttpMissError({ kind: 'not-found', reason: 'redirect', location: null, meta: META }),
      'item',
    ],
    [
      'HttpSchemaMismatchError',
      new HttpSchemaMismatchError({
        endpoint: META.endpoint,
        schemaError: schemaError ?? { issues: [] },
      }),
      'item',
    ],
    [
      'SourceDataError',
      new SourceDataError({
        source: 'senate.gov',
        entity: 'senate-vote',
        key: 'k',
        invariant: 'tally-mismatch',
        detail: 'd',
      }),
      'item',
    ],
    ['DuplicateKeyInBatchError', new DuplicateKeyInBatchError('votes', ['k']), 'item'],
    ['unique violation (23505) in the cause chain', withSqlState('23505'), 'item'],
    ['foreign key violation (23503)', withSqlState('23503'), 'item'],
    ['connection failure (08006)', withSqlState('08006'), 'fatal'],
    ['InvalidLoaderArgumentError', new InvalidLoaderArgumentError('bad'), 'fatal'],
    ['NoTrackedMembersError', new NoTrackedMembersError(119), 'fatal'],
    ['TypeError', new TypeError('bug'), 'fatal'],
    ['a thrown string', 'oops', 'fatal'],
  ] as const)('%s → %s', (_name, error, expected) => {
    expect(classifyItemError(error)).toBe(expected);
  });
});

describe('processItem', () => {
  it('returns the outcome with its key', async () => {
    const { logger } = createCapturingLogger();
    const result = await processItem({
      key: 'k1',
      logger,
      run: () => Promise.resolve({ kind: 'loaded' as const, n: 1 }),
    });
    expect(result).toEqual({ kind: 'loaded', n: 1, key: 'k1' });
  });

  it('turns an item error into a logged failure', async () => {
    const capturing = createCapturingLogger();
    const cause = new SourceDataError({
      source: 'senate.gov',
      entity: 'senate-vote',
      key: 'k2',
      invariant: 'tally-mismatch',
      detail: 'd',
    });
    const result = await processItem({
      key: 'k2',
      logger: capturing.logger,
      run: () => Promise.reject(cause),
    });
    expect(result).toMatchObject({ kind: 'failed', key: 'k2', transport: false, cause });
    expect(result.kind === 'failed' && result.error.code).toBe('INGEST_SOURCE_DATA');
    expect(capturing.records()).toEqual([
      expect.objectContaining({ msg: 'item failed', key: 'k2' }),
    ]);
  });

  it('marks transport failures', async () => {
    const { logger } = createCapturingLogger();
    const result = await processItem({
      key: 'k3',
      logger,
      run: () => Promise.reject(retryExhausted()),
    });
    expect(result).toMatchObject({ kind: 'failed', transport: true });
  });

  it('rethrows fatal errors', async () => {
    const { logger } = createCapturingLogger();
    const bug = new TypeError('bug');
    await expect(processItem({ key: 'k4', logger, run: () => Promise.reject(bug) })).rejects.toBe(
      bug,
    );
  });
});

describe('the transport breaker', () => {
  const failure = (key: string, transport: boolean): FailedItem => ({
    kind: 'failed',
    key,
    error: { type: 'Error', message: key },
    transport,
    cause: new Error(key),
  });

  it('counts only the trailing run of transport failures', () => {
    expect(trailingTransportFailures([])).toBe(0);
    expect(
      trailingTransportFailures([
        failure('a', true),
        { kind: 'loaded' },
        failure('b', true),
        failure('c', true),
      ]),
    ).toBe(2);
    expect(trailingTransportFailures([failure('a', true), failure('b', false)])).toBe(0);
  });

  it('trips at exactly five consecutive transport failures', () => {
    const four = Array.from(
      { length: CONSECUTIVE_TRANSPORT_FAILURES_BEFORE_ABORT - 1 },
      (_, index) => failure(`v${index}`, true),
    );
    expect(() => assertSourceAvailable(four)).not.toThrow();
    const five = [...four, failure('v4', true)];
    let thrown: unknown;
    try {
      assertSourceAvailable(five);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(SourceUnavailableError);
    expect(thrown instanceof SourceUnavailableError && thrown.lastItemKey).toBe('v4');
    expect(thrown instanceof SourceUnavailableError && thrown.cause).toBe(five[4]?.cause);
    expect(() => assertSourceAvailable([...five.slice(0, 4), { kind: 'loaded' }])).not.toThrow();
  });
});
