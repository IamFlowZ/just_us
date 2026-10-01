import { HttpRetryExhaustedError, HttpStatusError } from '@just-us/shared';
import { describe, expect, it } from 'vitest';
import { SourceDataError, SourceUnavailableError } from '../../common/errors.js';
import type { IngestRunFinish, IngestRunStore } from '../../common/ingest-run-store.js';
import type { ItemResult } from '../../common/item-results.js';
import { captureLogger } from '../testing/federal-harness.js';
import { loadedOutcome, processItem, runStep } from './step-runner.js';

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
    expect(captured.lines().filter((line) => line['msg'] === 'ingest item failed')).toHaveLength(2);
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
      { runs: store, logger },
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
    expect(report.counts).toMatchObject({ fetched: 2, inserted: 1, failed: 1 });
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
      { runs: store, logger },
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
      { runs: store, logger },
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
