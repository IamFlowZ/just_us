import { HttpRetryExhaustedError, HttpStatusError } from '@just-us/shared';
import { describe, expect, it } from 'vitest';
import {
  INGEST_ERROR_CODES,
  SourceDataError,
  SourceUnavailableError,
} from '../../common/errors.js';
import type { IngestRunFinish, IngestRunStore } from '../../common/ingest-run-store.js';
import type { ItemResult } from '../../common/item-results.js';
import {
  createFakeRunLock,
  LOCK_LOST_RUN_ERROR_PREFIX,
} from '../../common/testing/run-lock-loss.js';
import { FROZEN_CLOCK } from '../testing/federal-fixtures.js';
import { captureLogger } from '../testing/federal-harness.js';
import {
  loadedOutcome,
  partitionAndLogHolds,
  processItem,
  runStep,
  WATERMARK_HOLD_EXPIRED_LOG_MESSAGE,
} from './step-runner.js';

const ENDPOINT = 'GET https://api.congress.gov/v3/bill/119/hr/1';
const transportError = (): HttpRetryExhaustedError =>
  new HttpRetryExhaustedError({ endpoint: ENDPOINT, reason: 'max-attempts', attempts: [] });
const itemError = (): SourceDataError =>
  new SourceDataError({ source: 'congress.gov', entity: 'bill', key: 'k', problem: 'bad' });

function memoryRunStore(): {
  readonly store: IngestRunStore;
  readonly finished: () => readonly IngestRunFinish[];
} {
  const finishes: IngestRunFinish[] = [];
  const store: IngestRunStore = {
    lastSuccessfulWatermark: () => Promise.resolve(null),
    lastSuccessfulFullPass: () => Promise.resolve(null),
    lastSuccessfulRunStart: () => Promise.resolve(null),
    lastSuccessfulSourceModifiedAt: () => Promise.resolve(null),
    recordProgress: () => Promise.resolve(),
    start: () => Promise.resolve('run-1'),
    finish: (_id, result) => {
      finishes.push(result);
      return Promise.resolve();
    },
    abandonStaleRuns: () => Promise.resolve(0),
  };
  return { store, finished: () => finishes };
}

describe('processItem', () => {
  it('returns the outcome with its key', async () => {
    const { logger } = captureLogger();
    const result = await processItem({
      key: 'k',
      previous: [],
      holdWatermarkAt: null,
      logger,
      run: () =>
        Promise.resolve(
          loadedOutcome({ outcome: 'inserted', removed: 1, restored: 0 }, { tags: ['hydrated'] }),
        ),
    });
    expect(result).toMatchObject({
      kind: 'loaded',
      key: 'k',
      outcome: 'inserted',
      tags: ['hydrated'],
      removed: 1,
    });
  });

  it('turns item and transport errors into failed results with the hold, and logs them', async () => {
    const captured = captureLogger();
    const hold = new Date('2026-09-20T00:00:00Z');
    const failed = await processItem({
      key: 'k',
      previous: [],
      holdWatermarkAt: hold,
      logger: captured.logger,
      run: () => Promise.reject(itemError()),
    });
    expect(failed).toMatchObject({
      kind: 'failed',
      key: 'k',
      transport: false,
      holdWatermarkAt: hold,
      error: { code: 'INGEST_SOURCE_DATA' },
    });
    const transport = await processItem({
      key: 't',
      previous: [],
      holdWatermarkAt: null,
      logger: captured.logger,
      run: () => Promise.reject(transportError()),
    });
    expect(transport).toMatchObject({ kind: 'failed', transport: true });
    const failures = captured.lines().filter((line) => line['msg'] === 'ingest item failed');
    expect(failures).toHaveLength(2);
    expect(failures.map((line) => line['errorClass'])).toEqual(['item', 'transport']);
  });

  it('rethrows fatal errors (401/403, programmer errors)', async () => {
    const { logger } = captureLogger();
    const unauthorized = new HttpStatusError({
      endpoint: ENDPOINT,
      status: 403,
      headers: {},
      bodyPreview: '',
    });
    await expect(
      processItem({
        key: 'k',
        previous: [],
        holdWatermarkAt: null,
        logger,
        run: () => Promise.reject(unauthorized),
      }),
    ).rejects.toBe(unauthorized);
    await expect(
      processItem({
        key: 'k',
        previous: [],
        holdWatermarkAt: null,
        logger,
        run: () => Promise.reject(new TypeError('x')),
      }),
    ).rejects.toThrow(TypeError);
  });

  it('trips the breaker at exactly five consecutive transport failures', async () => {
    const { logger } = captureLogger();
    const results: ItemResult[] = [];
    for (let index = 0; index < 4; index += 1) {
      results.push(
        await processItem({
          key: `k${index}`,
          previous: results,
          holdWatermarkAt: null,
          logger,
          run: () => Promise.reject(transportError()),
        }),
      );
    }
    expect(results.every((result) => result.kind === 'failed')).toBe(true);
    await expect(
      processItem({
        key: 'k4',
        previous: results,
        holdWatermarkAt: null,
        logger,
        run: () => Promise.reject(transportError()),
      }),
    ).rejects.toBeInstanceOf(SourceUnavailableError);
    // A success or an item failure in between resets the count.
    const reset: ItemResult[] = [...results, { kind: 'skipped', key: 's', reason: 'amendment' }];
    expect(
      await processItem({
        key: 'k5',
        previous: reset,
        holdWatermarkAt: null,
        logger,
        run: () => Promise.reject(transportError()),
      }),
    ).toMatchObject({ kind: 'failed' });
  });
});

describe('runStep', () => {
  it('records counts and folds the watermark with holds', async () => {
    const { store, finished } = memoryRunStore();
    const { logger } = captureLogger();
    const report = await runStep(
      { runs: store, logger, clock: FROZEN_CLOCK },
      {
        scope: 'federal:bills:119',
        since: undefined,
        previousWatermark: new Date('2026-09-20T00:00:00Z'),
        execute: () =>
          Promise.resolve({
            results: [
              { ...loadedOutcome({ outcome: 'inserted', removed: 0, restored: 0 }), key: 'a' },
              {
                kind: 'failed',
                key: 'b',
                error: { type: 'Error', message: 'x' },
                transport: false,
                holdWatermarkAt: new Date('2026-09-21T00:00:00Z'),
              },
            ],
            fetched: 2,
            seen: [new Date('2026-09-22T00:00:00Z')],
          }),
      },
    );
    expect(report).toMatchObject({
      status: 'succeeded',
      watermark: new Date('2026-09-21T00:00:00Z'),
      error: null,
    });
    expect(report.counts).toMatchObject({
      fetched: 2,
      inserted: 1,
      failed: 1,
      failedByKind: { Error: 1 },
    });
    expect(report.counts).not.toHaveProperty('holdsExpired');
    expect(finished()).toEqual([
      {
        status: 'succeeded',
        counts: report.counts,
        watermark: new Date('2026-09-21T00:00:00Z'),
        error: null,
      },
    ]);
  });

  it('records a thrown step as failed without a watermark', async () => {
    const { store, finished } = memoryRunStore();
    const { logger } = captureLogger();
    const report = await runStep(
      { runs: store, logger, clock: FROZEN_CLOCK },
      {
        scope: 's',
        since: undefined,
        previousWatermark: null,
        execute: () => Promise.reject(itemError()),
      },
    );
    expect(report).toMatchObject({
      status: 'failed',
      watermark: null,
      error: { code: 'INGEST_SOURCE_DATA' },
    });
    expect(finished()[0]?.error).toBe('INGEST_SOURCE_DATA: congress.gov bill k: bad');
  });

  it('keeps partial counts on a step error after progress', async () => {
    const { store } = memoryRunStore();
    const { logger } = captureLogger();
    const report = await runStep(
      { runs: store, logger, clock: FROZEN_CLOCK },
      {
        scope: 's',
        since: undefined,
        previousWatermark: null,
        execute: () =>
          Promise.resolve({
            results: [
              {
                ...loadedOutcome(
                  { outcome: 'inserted', removed: 0, restored: 0 },
                  { tags: ['fallback'] },
                ),
                key: 'a',
              },
            ],
            fetched: 1,
            seen: [new Date()],
            stepError: transportError(),
          }),
      },
    );
    expect(report).toMatchObject({ status: 'failed', watermark: null });
    expect(report.counts).toMatchObject({ inserted: 1, fallback: 1 });
  });
});

describe('runStep: the 7-day watermark hold cap (M1-08 P1)', () => {
  const failedAt = (key: string, hold: Date) =>
    ({
      kind: 'failed',
      key,
      error: { type: 'SourceDataError', message: 'x', code: 'INGEST_SOURCE_DATA' },
      transport: false,
      holdWatermarkAt: hold,
    }) as const;

  it('folds a hold within seven days of the clock, and lets an older one expire (logged and counted)', async () => {
    // FROZEN_CLOCK is 2026-09-26T12:00Z: 09-20 is within seven days, 06-24 (M1-04's H.R. 5103) is not.
    const { store, finished } = memoryRunStore();
    const captured = captureLogger();
    const report = await runStep(
      { runs: store, logger: captured.logger, clock: FROZEN_CLOCK },
      {
        scope: 'federal:bills:119',
        since: new Date('2026-09-19T00:00:00Z'),
        previousWatermark: new Date('2026-09-20T00:00:00Z'),
        execute: () =>
          Promise.resolve({
            results: [
              failedAt('119-hr-5103', new Date('2026-06-24T00:00:00Z')),
              failedAt('119-hr-1', new Date('2026-09-20T06:00:00Z')),
            ],
            fetched: 2,
            seen: [new Date('2026-09-25T00:00:00Z')],
          }),
      },
    );
    expect(report.watermark).toEqual(new Date('2026-09-20T06:00:00Z'));
    expect(report.counts).toMatchObject({
      failed: 2,
      holdsExpired: 1,
      failedByKind: { INGEST_SOURCE_DATA: 2 },
    });
    expect(finished()[0]).toMatchObject({ watermark: new Date('2026-09-20T06:00:00Z') });
    expect(
      captured.lines().filter((line) => line['msg'] === WATERMARK_HOLD_EXPIRED_LOG_MESSAGE),
    ).toEqual([
      expect.objectContaining({
        level: 40,
        scope: 'federal:bills:119',
        holds: [{ key: '119-hr-5103', at: '2026-06-24T00:00:00.000Z' }],
      }),
    ]);
  });

  it('with every hold expired, the watermark advances as if nothing failed', async () => {
    const { store } = memoryRunStore();
    const report = await runStep(
      { runs: store, logger: captureLogger().logger, clock: FROZEN_CLOCK },
      {
        scope: 'federal:bills:119',
        since: undefined,
        previousWatermark: new Date('2026-09-20T00:00:00Z'),
        execute: () =>
          Promise.resolve({
            results: [failedAt('119-hr-5103', new Date('2026-09-19T11:59:59.999Z'))],
            fetched: 1,
            seen: [new Date('2026-09-25T00:00:00Z')],
          }),
      },
    );
    expect(report.watermark).toEqual(new Date('2026-09-25T00:00:00Z'));
    expect(report.counts.holdsExpired).toBe(1);
  });

  it('a hold exactly seven days old still holds', async () => {
    const { store } = memoryRunStore();
    const report = await runStep(
      { runs: store, logger: captureLogger().logger, clock: FROZEN_CLOCK },
      {
        scope: 's',
        since: undefined,
        previousWatermark: null,
        execute: () =>
          Promise.resolve({
            results: [failedAt('k', new Date('2026-09-19T12:00:00Z'))],
            fetched: 1,
            seen: [new Date('2026-09-25T00:00:00Z')],
          }),
      },
    );
    expect(report.watermark).toEqual(new Date('2026-09-19T12:00:00Z'));
    expect(report.counts).not.toHaveProperty('holdsExpired');
  });

  it('a failed step neither holds nor expires anything', async () => {
    const { store } = memoryRunStore();
    const captured = captureLogger();
    const report = await runStep(
      { runs: store, logger: captured.logger, clock: FROZEN_CLOCK },
      {
        scope: 's',
        since: undefined,
        previousWatermark: null,
        execute: () =>
          Promise.resolve({
            results: [failedAt('k', new Date('2026-01-01T00:00:00Z'))],
            fetched: 1,
            seen: [],
            stepError: transportError(),
          }),
      },
    );
    expect(report).toMatchObject({ status: 'failed', watermark: null });
    expect(report.counts).not.toHaveProperty('holdsExpired');
    expect(
      captured.lines().some((line) => line['msg'] === WATERMARK_HOLD_EXPIRED_LOG_MESSAGE),
    ).toBe(false);
  });

  it('partitionAndLogHolds logs nothing when no hold expired', () => {
    const captured = captureLogger();
    expect(
      partitionAndLogHolds([{ key: 'k', at: new Date('2026-09-25T00:00:00Z') }], {
        now: new Date(FROZEN_CLOCK.now()),
        scope: 's',
        logger: captured.logger,
      }),
    ).toEqual({
      active: [new Date('2026-09-25T00:00:00Z')],
      expired: 0,
      oldestExpiredAt: null,
      expiredHolds: [],
    });
    expect(captured.lines()).toEqual([]);
  });
});

describe('processItem and runStep when the run lock is lost (M1-16)', () => {
  const FEDERAL_LOCK_KEY = 0x4a55_0104;

  it('processItem throws the lost-lock reason before the work starts and logs no item failure', async () => {
    const captured = captureLogger();
    const lock = createFakeRunLock(FEDERAL_LOCK_KEY);
    lock.lose();
    let ran = false;
    const failure = await processItem({
      key: 'k',
      previous: [],
      holdWatermarkAt: null,
      logger: captured.logger,
      lockLost: lock.signal,
      run: () => {
        ran = true;
        return Promise.resolve(loadedOutcome({ outcome: 'inserted', removed: 0, restored: 0 }));
      },
    }).catch((error: unknown) => error);
    expect(failure).toBe(lock.signal.reason);
    expect(ran).toBe(false);
    expect(captured.lines()).toEqual([]);
  });

  it('a step whose lock is lost after its first item is recorded failed with INGEST_RUN_LOCK_LOST, its counts kept', async () => {
    const { store, finished } = memoryRunStore();
    const { logger } = captureLogger();
    const lock = createFakeRunLock(FEDERAL_LOCK_KEY);
    const keys = ['a', 'b', 'c'] as const;
    const started: string[] = [];
    // The shape every federal step has: items through processItem, a throw becomes stepError.
    const execute = async () => {
      const results: ItemResult[] = [];
      try {
        for (const key of keys) {
          results.push(
            await processItem({
              key,
              previous: results,
              holdWatermarkAt: null,
              logger,
              lockLost: lock.signal,
              run: async () => {
                started.push(key);
                lock.lose();
                return loadedOutcome({ outcome: 'inserted', removed: 0, restored: 0 });
              },
            }),
          );
        }
        return { results, fetched: keys.length, seen: [] };
      } catch (error) {
        return { results, fetched: results.length, seen: [], stepError: error };
      }
    };
    const report = await runStep(
      { runs: store, logger, clock: FROZEN_CLOCK },
      { scope: 'federal:members:119', since: undefined, previousWatermark: null, execute },
    );
    expect(started).toEqual(['a']);
    expect(report).toMatchObject({
      status: 'failed',
      watermark: null,
      error: { code: INGEST_ERROR_CODES.INGEST_RUN_LOCK_LOST },
    });
    expect(report.counts).toMatchObject({ fetched: 1, inserted: 1 });
    const [finish] = finished();
    expect(finish?.status).toBe('failed');
    expect(finish?.counts).toMatchObject({ fetched: 1, inserted: 1 });
    expect(finish?.error?.startsWith(LOCK_LOST_RUN_ERROR_PREFIX)).toBe(true);
  });
});
