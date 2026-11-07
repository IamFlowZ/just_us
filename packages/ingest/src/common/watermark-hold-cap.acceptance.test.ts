/**
 * M1-08 P1 / AC9 (tester): the watermark hold cap, from the design's §1.5 and §3.1 alone. A failed item
 * holds its scope's watermark for at most 7 days measured from the run's clock; an older hold expires,
 * no longer pulls the watermark back, and is counted. Pure functions plus the federal step runner with
 * a fake store and a clock moved by hand (no database, no network).
 */
import type { IngestRunCounts } from '@just-us/db';
import { createLogger, type Logger } from '@just-us/shared';
import { describe, expect, it } from 'vitest';
import { runStep, WATERMARK_HOLD_EXPIRED_LOG_MESSAGE } from '../federal/steps/step-runner.js';
import type { IngestRunStore } from './ingest-run-store.js';
import type { ItemResult } from './item-results.js';
import {
  foldWatermark,
  MAX_WATERMARK_HOLD_AGE_MS,
  partitionWatermarkHolds,
  resolveSince,
  WATERMARK_OVERLAP_MS,
  type WatermarkHold,
} from './watermark.js';

const DAY_MS = 86_400_000;
const NOW = new Date('2026-10-10T12:00:00.000Z');

function hold(key: string, at: Date): WatermarkHold {
  return { key, at };
}

describe('partitionWatermarkHolds: the 7-day boundary', () => {
  it('is exactly seven days', () => {
    expect(MAX_WATERMARK_HOLD_AGE_MS).toBe(7 * DAY_MS);
  });

  it('keeps a hold of exactly 7 days active and expires one 1 ms older', () => {
    const exactly = new Date(NOW.getTime() - 7 * DAY_MS);
    const older = new Date(NOW.getTime() - 7 * DAY_MS - 1);
    const newer = new Date(NOW.getTime() - 7 * DAY_MS + 1);
    const { active, expired } = partitionWatermarkHolds(
      [hold('exactly', exactly), hold('older', older), hold('newer', newer)],
      NOW,
    );
    expect(active.map((h) => h.key)).toEqual(['exactly', 'newer']);
    expect(expired.map((h) => h.key)).toEqual(['older']);
  });

  it('keeps a hold dated in the future active (a clock skew must not drop a failure)', () => {
    const { active, expired } = partitionWatermarkHolds(
      [hold('future', new Date(NOW.getTime() + DAY_MS))],
      NOW,
    );
    expect(active).toHaveLength(1);
    expect(expired).toEqual([]);
  });

  it('preserves input order within each list and never mutates the input', () => {
    const holds = Object.freeze([
      hold('b-old', new Date(NOW.getTime() - 30 * DAY_MS)),
      hold('a-new', new Date(NOW.getTime() - DAY_MS)),
      hold('c-old', new Date(NOW.getTime() - 9 * DAY_MS)),
      hold('d-new', new Date(NOW.getTime() - 2 * DAY_MS)),
    ]);
    const { active, expired } = partitionWatermarkHolds(holds, NOW);
    expect(active.map((h) => h.key)).toEqual(['a-new', 'd-new']);
    expect(expired.map((h) => h.key)).toEqual(['b-old', 'c-old']);
    expect(holds.map((h) => h.key)).toEqual(['b-old', 'a-new', 'c-old', 'd-new']);
  });

  it('returns two empty lists for no holds', () => {
    expect(partitionWatermarkHolds([], NOW)).toEqual({ active: [], expired: [] });
  });

  it('honours a different cap', () => {
    const { active, expired } = partitionWatermarkHolds(
      [hold('two-days', new Date(NOW.getTime() - 2 * DAY_MS))],
      NOW,
      DAY_MS,
    );
    expect(active).toEqual([]);
    expect(expired).toHaveLength(1);
  });

  it.each([
    ['an invalid now', new Date(Number.NaN), MAX_WATERMARK_HOLD_AGE_MS],
    ['a zero cap', NOW, 0],
    ['a negative cap', NOW, -1],
    ['a fractional cap', NOW, 1.5],
    ['an infinite cap', NOW, Number.POSITIVE_INFINITY],
    ['a NaN cap', NOW, Number.NaN],
  ])('throws RangeError for %s (a programmer error)', (_label, now, cap) => {
    expect(() => partitionWatermarkHolds([], now, cap)).toThrow(RangeError);
  });

  it('throws RangeError for a hold with an invalid instant rather than silently keeping it', () => {
    expect(() => partitionWatermarkHolds([hold('bad', new Date(Number.NaN))], NOW)).toThrow(
      RangeError,
    );
  });
});

describe('the cap bounds every incremental window (the reason it exists)', () => {
  const previous = new Date(NOW.getTime() - 3 * DAY_MS);

  function windowStart(holds: readonly WatermarkHold[], seen: readonly Date[]): Date | undefined {
    const { active } = partitionWatermarkHolds(holds, NOW);
    const watermark = foldWatermark({
      previous,
      seen,
      holds: active.map((h) => h.at),
    });
    return resolveSince({ explicitSince: undefined, lastSuccessfulWatermark: watermark });
  }

  it('an active hold pulls the next window back to hold − 1 day', () => {
    const at = new Date(NOW.getTime() - 5 * DAY_MS);
    expect(windowStart([hold('x', at)], [])).toEqual(new Date(at.getTime() - WATERMARK_OVERLAP_MS));
  });

  it('a hold older than the cap no longer pulls the window back', () => {
    const at = new Date(NOW.getTime() - 40 * DAY_MS);
    expect(windowStart([hold('x', at)], [])).toEqual(
      new Date(previous.getTime() - WATERMARK_OVERLAP_MS),
    );
  });

  it('whatever fails, the window never reaches back further than 7 days + the overlap before now', () => {
    const ages = [0.5, 1, 3, 6.9, 7, 7.0001, 8, 30, 400].map((days) => days * DAY_MS);
    const earliestAllowed = NOW.getTime() - MAX_WATERMARK_HOLD_AGE_MS - WATERMARK_OVERLAP_MS;
    for (const age of ages) {
      const start = windowStart([hold('x', new Date(NOW.getTime() - age))], []);
      expect(start?.getTime(), `age ${age / DAY_MS} days`).toBeGreaterThanOrEqual(earliestAllowed);
    }
  });

  it('with only expired holds the fold equals the base (all expired → no hold)', () => {
    const { active } = partitionWatermarkHolds(
      [
        hold('a', new Date(NOW.getTime() - 20 * DAY_MS)),
        hold('b', new Date(NOW.getTime() - 9 * DAY_MS)),
      ],
      NOW,
    );
    expect(active).toEqual([]);
    expect(foldWatermark({ previous, seen: [], holds: [] })).toEqual(previous);
  });

  it('the earliest ACTIVE hold wins among several', () => {
    const early = new Date(NOW.getTime() - 6 * DAY_MS);
    const late = new Date(NOW.getTime() - 1 * DAY_MS);
    const { active } = partitionWatermarkHolds([hold('late', late), hold('early', early)], NOW);
    expect(foldWatermark({ previous, seen: [], holds: active.map((h) => h.at) })).toEqual(early);
  });
});

/** A fake run store: records what `runStep` finishes. */
function fakeStore(): {
  readonly store: IngestRunStore;
  readonly finished: () => readonly {
    readonly counts: IngestRunCounts;
    readonly watermark: Date | null;
  }[];
} {
  const finished: { counts: IngestRunCounts; watermark: Date | null }[] = [];
  const store: IngestRunStore = {
    lastSuccessfulWatermark: () => Promise.resolve(null),
    lastSuccessfulFullPass: () => Promise.resolve(null),
    lastSuccessfulRunStart: () => Promise.resolve(null),
    lastSuccessfulSourceModifiedAt: () => Promise.resolve(null),
    start: () => Promise.resolve('run-1'),
    recordProgress: () => Promise.resolve(),
    finish: (_runId, result) => {
      finished.push({ counts: result.counts, watermark: result.watermark });
      return Promise.resolve();
    },
    abandonStaleRuns: () => Promise.resolve(0),
  };
  return { store, finished: () => finished };
}

function capturingLogger(): {
  readonly logger: Logger;
  readonly lines: () => readonly Record<string, unknown>[];
} {
  const lines: Record<string, unknown>[] = [];
  const logger = createLogger({
    level: 'debug',
    destination: {
      write: (line: string) => {
        lines.push(JSON.parse(line) as Record<string, unknown>);
      },
    },
  });
  return { logger, lines: () => lines };
}

function failedItem(key: string, holdAt: Date | null): ItemResult {
  return {
    kind: 'failed',
    key,
    error: { type: 'SourceDataError', message: 'boom', code: 'INGEST_SOURCE_DATA' },
    transport: false,
    holdWatermarkAt: holdAt,
  };
}

describe('the federal step runner applies the cap (members, House votes and bills share it)', () => {
  const previous = new Date('2026-10-09T00:00:00.000Z');

  async function runWith(results: readonly ItemResult[], seen: readonly Date[] = []) {
    const { store, finished } = fakeStore();
    const logging = capturingLogger();
    const report = await runStep(
      {
        runs: store,
        logger: logging.logger,
        clock: { now: () => NOW.getTime(), sleep: () => Promise.resolve() },
      },
      {
        scope: 'federal:bills:119',
        since: undefined,
        previousWatermark: previous,
        execute: () => Promise.resolve({ results, fetched: results.length, seen }),
      },
    );
    return { report, row: finished()[0], logs: logging.lines() };
  }

  it('an active hold keeps the watermark back and counts nothing expired', async () => {
    const at = new Date(NOW.getTime() - 3 * DAY_MS);
    const { report, row } = await runWith([failedItem('119-hr-5103', at)]);
    expect(report.status).toBe('succeeded');
    expect(report.watermark).toEqual(at);
    expect(row?.watermark).toEqual(at);
    expect(report.counts).not.toHaveProperty('holdsExpired');
    expect(report.counts.failed).toBe(1);
    expect(report.counts.failedByKind).toEqual({ INGEST_SOURCE_DATA: 1 });
  });

  it('a hold of exactly 7 days is active; 7 days + 1 ms is expired, logged and counted', async () => {
    const exactly = new Date(NOW.getTime() - 7 * DAY_MS);
    const kept = await runWith([failedItem('exact', exactly)]);
    expect(kept.report.watermark).toEqual(exactly);
    expect(kept.report.counts).not.toHaveProperty('holdsExpired');
    expect(kept.report.counts).not.toHaveProperty('holdsExpiredOldestAt');

    const older = new Date(NOW.getTime() - 7 * DAY_MS - 1);
    const dropped = await runWith([failedItem('older', older)]);
    expect(dropped.report.watermark).toEqual(previous);
    expect(dropped.report.counts.holdsExpired).toBe(1);
    expect(dropped.report.counts.holdsExpiredOldestAt).toBe(older.toISOString());
    // §12: the hold by key, for QA's record; a full pass (no window) lists no retried keys.
    expect(dropped.report.counts.expiredHolds).toEqual([{ key: 'older', at: older.toISOString() }]);
    expect(dropped.report.counts).not.toHaveProperty('retriedKeys');
    expect(dropped.report.counts.failed).toBe(1);
    const warning = dropped.logs.find((line) => line['msg'] === WATERMARK_HOLD_EXPIRED_LOG_MESSAGE);
    expect(warning).toMatchObject({
      level: 40,
      scope: 'federal:bills:119',
      holds: [{ key: 'older', at: older.toISOString() }],
    });
  });

  it('mixes active and expired holds: the active one holds, the expired one is counted', async () => {
    const active = new Date(NOW.getTime() - 2 * DAY_MS);
    const expired = new Date(NOW.getTime() - 12 * DAY_MS);
    const { report } = await runWith([failedItem('a', active), failedItem('e', expired)]);
    expect(report.watermark).toEqual(active);
    expect(report.counts).toMatchObject({
      failed: 2,
      holdsExpired: 1,
      holdsExpiredOldestAt: expired.toISOString(),
    });
  });

  it('a failed item without a hold instant neither holds nor expires', async () => {
    const { report } = await runWith([failedItem('no-date', null)]);
    expect(report.watermark).toEqual(previous);
    expect(report.counts).not.toHaveProperty('holdsExpired');
    expect(report.counts.failed).toBe(1);
  });

  it('advances past a long-expired hold when the step saw newer updates', async () => {
    const seen = new Date(NOW.getTime() - 2 * 3_600_000);
    const { report } = await runWith(
      [failedItem('stale', new Date(NOW.getTime() - 60 * DAY_MS))],
      [seen],
    );
    expect(report.watermark).toEqual(seen);
  });
});
