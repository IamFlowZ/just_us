import {
  createDailyBudgetTracker,
  createLogger,
  type DailyBudgetUsage,
  systemClock,
  utcDayKey,
} from '@just-us/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { apiRequestsOnUtcDay, type StepRequestCounts } from '../../common/ingest-run-requests.js';
import { createRequestMeter } from './request-meter.js';

/**
 * M1-12 AC7/AC9, tester's view: one Open States step that starts at 23:59:59.900Z and crosses two
 * UTC midnights. The tracker (shared) decides the day of each request; the meter persists the
 * step's count on the last day; a reader asking for a day gets exactly what that day consumed.
 */

const STEP_START = Date.parse('2026-10-03T23:59:59.900Z');

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(STEP_START);
});
afterEach(() => {
  vi.useRealTimers();
});

function rig(options: { readonly seed?: number } = {}) {
  const persisted: { readonly runId: string; readonly counts: StepRequestCounts }[] = [];
  const meter = createRequestMeter(async (runId, counts) => {
    persisted.push({ runId, counts });
  }, systemClock);
  const usages: DailyBudgetUsage[] = [];
  const tracker = createDailyBudgetTracker({
    host: 'v3.openstates.org',
    limit: 250,
    clock: systemClock,
    logger: createLogger({ level: 'silent', destination: { write: () => undefined } }),
    persistence: {
      consumedToday: options.seed ?? 0,
      onConsumed: async (usage) => {
        usages.push(usage);
        await meter.onConsumed(usage);
      },
    },
  });
  return { meter, tracker, persisted, usages };
}

describe('a step across two UTC midnights', () => {
  it("persists the step total, the last UTC day and that day's count after every request", async () => {
    const { meter, tracker, persisted } = rig();
    meter.beginStep('run-1', new Date(STEP_START));
    const at = async (iso: string, times: number): Promise<void> => {
      vi.setSystemTime(Date.parse(iso));
      for (let call = 0; call < times; call += 1) {
        await tracker.consume();
      }
    };
    await at('2026-10-03T23:59:59.900Z', 1);
    await at('2026-10-03T23:59:59.999Z', 2);
    await at('2026-10-04T00:00:00.000Z', 1);
    await at('2026-10-04T23:59:59.999Z', 2);
    await at('2026-10-05T00:00:00.000Z', 3);
    expect(persisted.map(({ counts }) => counts)).toEqual([
      { apiRequests: 1, lastUtcDay: '2026-10-03', onLastUtcDay: 1 },
      { apiRequests: 2, lastUtcDay: '2026-10-03', onLastUtcDay: 2 },
      { apiRequests: 3, lastUtcDay: '2026-10-03', onLastUtcDay: 3 },
      { apiRequests: 4, lastUtcDay: '2026-10-04', onLastUtcDay: 1 },
      { apiRequests: 5, lastUtcDay: '2026-10-04', onLastUtcDay: 2 },
      { apiRequests: 6, lastUtcDay: '2026-10-04', onLastUtcDay: 3 },
      { apiRequests: 7, lastUtcDay: '2026-10-05', onLastUtcDay: 1 },
      { apiRequests: 8, lastUtcDay: '2026-10-05', onLastUtcDay: 2 },
      { apiRequests: 9, lastUtcDay: '2026-10-05', onLastUtcDay: 3 },
    ]);
    expect(meter.stepRequests()).toBe(9);
    expect(meter.totalRequests()).toBe(9);
    expect(meter.requestsToday()).toBe(3);
  });

  it('after each request the reader, the meter and the tracker agree on how much today has consumed', async () => {
    const { meter, tracker, persisted } = rig();
    const startedAt = new Date(STEP_START);
    meter.beginStep('run-1', startedAt);
    const instants = [
      '2026-10-03T23:59:59.900Z',
      '2026-10-03T23:59:59.999Z',
      '2026-10-04T00:00:00.000Z',
      '2026-10-04T12:00:00.000Z',
      '2026-10-04T23:59:59.999Z',
      '2026-10-05T00:00:00.000Z',
      '2026-10-05T00:00:00.001Z',
    ];
    for (const iso of instants) {
      vi.setSystemTime(Date.parse(iso));
      const usage = await tracker.consume();
      expect(usage.utcDay).toBe(utcDayKey(Date.parse(iso)));
      const last = persisted.at(-1);
      expect(last?.counts.lastUtcDay).toBe(usage.utcDay);
      const readByReader = apiRequestsOnUtcDay(
        {
          apiRequests: last?.counts.apiRequests,
          apiRequestsLastUtcDay: last?.counts.lastUtcDay,
          apiRequestsOnLastUtcDay: last?.counts.onLastUtcDay,
        },
        startedAt,
        usage.utcDay,
      );
      expect(readByReader).toBe(usage.used);
      expect(meter.requestsToday()).toBe(usage.used);
      expect(tracker.usage().used).toBe(usage.used);
    }
  });

  it('a seed from the creation day does not carry into later days, and the meter never sees it', async () => {
    const { meter, tracker, usages } = rig({ seed: 249 });
    meter.beginStep('run-1', new Date(STEP_START));
    await tracker.consume(); // 250th of day 1
    vi.setSystemTime(Date.parse('2026-10-04T00:00:00.000Z'));
    const next = await tracker.consume();
    expect(next).toMatchObject({ used: 1, utcDay: '2026-10-04' });
    expect(usages.map((usage) => usage.used)).toEqual([250, 1]);
    // The meter counts this process's requests only: 2, not 251.
    expect(meter.stepRequests()).toBe(2);
    expect(meter.requestsToday()).toBe(1);
  });

  it('a second step restarts its own counters but keeps the process-wide count for the day', async () => {
    const { meter, tracker, persisted } = rig();
    meter.beginStep('run-1', new Date(STEP_START));
    await tracker.consume();
    await tracker.consume();
    vi.setSystemTime(Date.parse('2026-10-04T00:00:01.000Z'));
    meter.beginStep('run-2', new Date());
    await tracker.consume();
    expect(persisted.at(-1)).toEqual({
      runId: 'run-2',
      counts: { apiRequests: 1, lastUtcDay: '2026-10-04', onLastUtcDay: 1 },
    });
    expect(meter.totalRequests()).toBe(3);
    expect(meter.requestsToday()).toBe(1);
  });

  it('a step that begins on one day and makes its first request on the next reports only the new day', async () => {
    const { meter, tracker, persisted } = rig();
    meter.beginStep('run-1', new Date(STEP_START));
    vi.setSystemTime(Date.parse('2026-10-04T08:00:00.000Z'));
    await tracker.consume();
    expect(persisted).toEqual([
      { runId: 'run-1', counts: { apiRequests: 1, lastUtcDay: '2026-10-04', onLastUtcDay: 1 } },
    ]);
  });

  it('without a running step nothing is persisted but the counts still advance', async () => {
    const { meter, tracker, persisted } = rig();
    meter.beginStep(null, new Date(STEP_START));
    await tracker.consume();
    expect(persisted).toEqual([]);
    expect(meter.totalRequests()).toBe(1);
  });

  it('a persistence failure fails the request that triggered it and the count stays advanced (never silent)', async () => {
    const meter = createRequestMeter(async () => {
      throw new Error('database stalled');
    }, systemClock);
    const tracker = createDailyBudgetTracker({
      host: 'v3.openstates.org',
      limit: 250,
      clock: systemClock,
      logger: createLogger({ level: 'silent', destination: { write: () => undefined } }),
      persistence: { onConsumed: meter.onConsumed },
    });
    meter.beginStep('run-1', new Date(STEP_START));
    await expect(tracker.consume()).rejects.toThrow('database stalled');
    expect(tracker.usage().used).toBe(1);
    expect(meter.stepRequests()).toBe(1);
  });
});
