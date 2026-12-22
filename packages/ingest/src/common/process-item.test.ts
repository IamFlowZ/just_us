import { HttpRetryExhaustedError } from '@just-us/shared';
import { describe, expect, it } from 'vitest';
import { createCapturingLogger } from '../federal/senate/testing/database-fixtures.js';
import { IngestRunLockLostError, SourceDataError, SourceUnavailableError } from './errors.js';
import {
  assertSourceAvailable,
  CONSECUTIVE_TRANSPORT_FAILURES_BEFORE_ABORT,
  type FailedItem,
  ITEM_FAILED_LOG_MESSAGE,
  processItem,
  trailingTransportFailures,
} from './process-item.js';
import { createFakeRunLock } from './testing/run-lock-loss.js';

function retryExhausted(): HttpRetryExhaustedError {
  return new HttpRetryExhaustedError({
    endpoint: 'GET https://www.senate.gov/x.xml',
    reason: 'max-attempts',
    attempts: [],
  });
}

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

  it('turns an item error into a failure logged as "ingest item failed"', async () => {
    const capturing = createCapturingLogger();
    const cause = new SourceDataError({
      source: 'senate.gov',
      entity: 'senate-vote',
      key: 'k2',
      invariant: 'tally-mismatch',
      problem: 'd',
    });
    const result = await processItem({
      key: 'k2',
      logger: capturing.logger,
      run: () => Promise.reject(cause),
    });
    expect(result).toMatchObject({ kind: 'failed', key: 'k2', transport: false, cause });
    expect(result.kind === 'failed' && result.error.code).toBe('INGEST_SOURCE_DATA');
    expect(ITEM_FAILED_LOG_MESSAGE).toBe('ingest item failed');
    expect(capturing.records()).toEqual([
      expect.objectContaining({ msg: 'ingest item failed', key: 'k2', errorClass: 'item' }),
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
    expect(CONSECUTIVE_TRANSPORT_FAILURES_BEFORE_ABORT).toBe(5);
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

  it('reads the federal ItemResult shape too (no cause field)', () => {
    const federalFailure = {
      kind: 'failed',
      key: 'f',
      error: { type: 'Error', message: 'x' },
      transport: true,
      holdWatermarkAt: null,
    } as const;
    expect(trailingTransportFailures([federalFailure, federalFailure])).toBe(2);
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

describe('processItem and the run lock (M1-16)', () => {
  it('throws the lost-lock reason before the work starts, outside the item isolation', async () => {
    const capturing = createCapturingLogger();
    const lock = createFakeRunLock(0x4a55_0104);
    lock.lose();
    let ran = false;
    const failure = await processItem({
      key: 'v1',
      logger: capturing.logger,
      lockLost: lock.signal,
      run: () => {
        ran = true;
        return Promise.resolve({ kind: 'loaded' as const });
      },
    }).catch((error: unknown) => error);
    expect(failure).toBe(lock.signal.reason);
    expect(failure).toBeInstanceOf(IngestRunLockLostError);
    expect(ran).toBe(false);
    // Not an item failure: nothing is logged as one.
    expect(capturing.records()).toEqual([]);
  });

  it('runs the work while the lock is held', async () => {
    const { logger } = createCapturingLogger();
    const result = await processItem({
      key: 'v2',
      logger,
      lockLost: createFakeRunLock(0x4a55_0104).signal,
      run: () => Promise.resolve({ kind: 'loaded' as const }),
    });
    expect(result).toEqual({ kind: 'loaded', key: 'v2' });
  });
});
