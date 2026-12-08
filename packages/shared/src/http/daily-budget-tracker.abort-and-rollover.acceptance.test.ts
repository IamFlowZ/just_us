import { getEventListeners } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { createLogger } from '../logging/create-logger.js';
import { systemClock } from './clock.js';
import type { DailyBudgetUsage } from './daily-budget.js';
import {
  createDailyBudgetTracker,
  LATE_BUDGET_PERSISTENCE_FAILURE_LOG_MESSAGE,
} from './daily-budget-tracker.js';
import { perSecond } from './host-policy.js';
import { createHttpClient } from './http-client.js';
import { HttpDailyBudgetExhaustedError } from './http-errors.js';
import {
  fulfilledValue,
  logCapture,
  rejectionOf,
  respondJson,
  scriptedFetch,
  settle,
  sleepRecordingClock,
  successOf,
} from './testing/fake-http.js';

/**
 * M1-12 AC3 (consume honours the signal; no refund) and AC7 (rollover at each UTC midnight),
 * from the card and the design's public interface only.
 */

const START = Date.parse('2026-10-03T12:00:00.000Z');
const OPENSTATES_URL = new URL('https://v3.openstates.org/people?jurisdiction=Indiana');
const anySchema = z.unknown();

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(START);
});
afterEach(() => {
  vi.useRealTimers();
});

function tracker(options: {
  readonly limit?: number;
  readonly consumedToday?: number;
  readonly onConsumed?: (usage: DailyBudgetUsage) => void | Promise<void>;
}) {
  const capture = logCapture();
  const logger = createLogger({ level: 'debug', destination: capture.destination });
  const instance = createDailyBudgetTracker({
    host: 'v3.openstates.org',
    limit: options.limit ?? 250,
    clock: systemClock,
    logger,
    persistence: { consumedToday: options.consumedToday, onConsumed: options.onConsumed },
  });
  return { instance, capture };
}

describe('AC3: consume(signal)', () => {
  it('an already-aborted signal rejects with its reason at once, counts nothing and never calls onConsumed', async () => {
    const onConsumed = vi.fn();
    const { instance } = tracker({ onConsumed });
    const controller = new AbortController();
    const reason = new Error('Ctrl-C');
    controller.abort(reason);
    await expect(instance.consume(controller.signal)).rejects.toBe(reason);
    expect(instance.usage().used).toBe(0);
    expect(onConsumed).not.toHaveBeenCalled();
  });

  it('an already-aborted signal wins over an exhausted budget (and still counts nothing)', async () => {
    const { instance } = tracker({ limit: 1, consumedToday: 1 });
    const controller = new AbortController();
    controller.abort(new Error('first'));
    await expect(instance.consume(controller.signal)).rejects.toThrow('first');
    await expect(instance.consume()).rejects.toBeInstanceOf(HttpDailyBudgetExhaustedError);
    expect(instance.usage().used).toBe(1);
  });

  it('a hung onConsumed is abandoned at the abort instant; the slot stays counted (no refund)', async () => {
    const { instance } = tracker({ onConsumed: () => new Promise<void>(() => undefined) });
    const controller = new AbortController();
    const reason = new Error('Ctrl-C');
    let settledAt = -1;
    const pending = settle(
      instance.consume(controller.signal).finally(() => {
        settledAt = Date.now() - START;
      }),
    );
    await vi.advanceTimersByTimeAsync(2_999);
    expect(settledAt).toBe(-1);
    setTimeout(() => controller.abort(reason), 1);
    await vi.advanceTimersByTimeAsync(1);
    expect(rejectionOf(await pending)).toBe(reason);
    expect(settledAt).toBe(3_000);
    expect(instance.usage().used).toBe(1);
  });

  it('a late onConsumed rejection is logged once at error and never thrown or left unhandled', async () => {
    let rejectLater: (error: Error) => void = () => undefined;
    const { instance, capture } = tracker({
      onConsumed: () =>
        new Promise<void>((_resolve, reject) => {
          rejectLater = reject;
        }),
    });
    const controller = new AbortController();
    const pending = settle(instance.consume(controller.signal));
    controller.abort(new Error('Ctrl-C'));
    await pending;
    expect(capture.records().filter((line) => line.level === 50)).toEqual([]);
    rejectLater(new Error('connection reset'));
    await vi.advanceTimersByTimeAsync(0);
    const errors = capture
      .records()
      .filter((line) => line.msg === LATE_BUDGET_PERSISTENCE_FAILURE_LOG_MESSAGE);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatchObject({ level: 50, host: 'v3.openstates.org' });
    expect(errors[0]?.['usage']).toMatchObject({ used: 1, utcDay: '2026-10-03' });
    expect(JSON.stringify(errors[0]?.['err'])).toContain('connection reset');
    // The count is not rolled back by the failure.
    expect(instance.usage().used).toBe(1);
  });

  it('a late onConsumed that resolves logs nothing', async () => {
    let resolveLater: () => void = () => undefined;
    const { instance, capture } = tracker({
      onConsumed: () =>
        new Promise<void>((resolve) => {
          resolveLater = resolve;
        }),
    });
    const controller = new AbortController();
    const pending = settle(instance.consume(controller.signal));
    controller.abort(new Error('x'));
    await pending;
    resolveLater();
    await vi.advanceTimersByTimeAsync(0);
    expect(capture.raw()).toBe('');
  });

  it('a late rejection with a non-Error value is still logged, not lost', async () => {
    let rejectLater: (value: unknown) => void = () => undefined;
    const { instance, capture } = tracker({
      onConsumed: () =>
        new Promise<void>((_resolve, reject) => {
          rejectLater = reject;
        }),
    });
    const controller = new AbortController();
    const pending = settle(instance.consume(controller.signal));
    controller.abort(new Error('x'));
    await pending;
    rejectLater('plain string failure');
    await vi.advanceTimersByTimeAsync(0);
    expect(capture.records().filter((line) => line.level === 50)).toHaveLength(1);
  });

  it('an onConsumed that rejects before any abort rejects consume with that error; the slot is still counted', async () => {
    const failure = new Error('write failed');
    const { instance } = tracker({ onConsumed: () => Promise.reject(failure) });
    await expect(instance.consume(new AbortController().signal)).rejects.toBe(failure);
    expect(instance.usage().used).toBe(1);
  });

  it('a synchronous throw from onConsumed propagates (with and without a signal) and the slot stays counted', async () => {
    const failure = new Error('sync');
    const { instance } = tracker({
      onConsumed: () => {
        throw failure;
      },
    });
    await expect(instance.consume()).rejects.toBe(failure);
    await expect(instance.consume(new AbortController().signal)).rejects.toBe(failure);
    expect(instance.usage().used).toBe(2);
  });

  it('without a signal, consume awaits onConsumed to completion', async () => {
    const { instance } = tracker({
      onConsumed: () => new Promise<void>((resolve) => setTimeout(resolve, 500)),
    });
    let done = false;
    const pending = instance.consume().then(() => {
      done = true;
    });
    await vi.advanceTimersByTimeAsync(499);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await pending;
    expect(done).toBe(true);
  });

  it('100 completed consumes on one long-lived signal leave no listener; aborting afterwards logs and rejects nothing', async () => {
    const { instance, capture } = tracker({
      limit: 1_000,
      onConsumed: () => Promise.resolve(),
    });
    const controller = new AbortController();
    for (let call = 0; call < 100; call += 1) {
      await instance.consume(controller.signal);
    }
    expect(getEventListeners(controller.signal, 'abort')).toHaveLength(0);
    controller.abort(new Error('later'));
    await vi.advanceTimersByTimeAsync(0);
    expect(capture.raw()).toBe('');
    expect(instance.usage().used).toBe(100);
  });

  it('an exhausted budget throws HttpDailyBudgetExhaustedError and counts nothing', async () => {
    const onConsumed = vi.fn();
    const { instance } = tracker({ limit: 3, consumedToday: 3, onConsumed });
    await expect(instance.consume(new AbortController().signal)).rejects.toBeInstanceOf(
      HttpDailyBudgetExhaustedError,
    );
    expect(onConsumed).not.toHaveBeenCalled();
    expect(instance.usage().used).toBe(3);
  });
});

describe('AC3 through the client: abort while the budget write hangs, and while queued in the limiter', () => {
  function openStatesClient(
    onConsumed: (usage: DailyBudgetUsage) => void | Promise<void>,
    steps = 3,
  ) {
    const fake = scriptedFetch(Array.from({ length: steps }, () => respondJson('{}')));
    const recording = sleepRecordingClock();
    const client = createHttpClient({
      fetch: fake.fetch,
      clock: recording.clock,
      random: () => 0,
      dailyBudgets: { 'v3.openstates.org': { consumedToday: 240, onConsumed } },
    });
    return { client, calls: fake.calls };
  }

  it('Ctrl-C while onConsumed hangs ends the request at the abort, with zero fetches and the slot still counted', async () => {
    const { client, calls } = openStatesClient(() => new Promise<void>(() => undefined));
    const controller = new AbortController();
    const pending = settle(
      client.getJson(OPENSTATES_URL, anySchema, { signal: controller.signal }),
    );
    await vi.advanceTimersByTimeAsync(3_000);
    controller.abort(new Error('Ctrl-C'));
    const error = rejectionOf(await pending);
    expect((error as { code?: string }).code).toBe('HTTP_ABORTED');
    expect(calls).toHaveLength(0);
    expect(Date.now() - START).toBe(3_000);
    expect(client.budgetUsage('v3.openstates.org')?.used).toBe(241);
  });

  it('an attempt aborted while queued in the limiter keeps its slot, and its token goes back to the next caller', async () => {
    const usages: DailyBudgetUsage[] = [];
    const { client, calls } = openStatesClient((usage) => void usages.push(usage));
    const first = settle(client.getJson(OPENSTATES_URL, anySchema));
    const controller = new AbortController();
    const queued = settle(client.getJson(OPENSTATES_URL, anySchema, { signal: controller.signal }));
    await vi.advanceTimersByTimeAsync(1_000);
    controller.abort(new Error('Ctrl-C'));
    expect((rejectionOf(await queued) as { code?: string }).code).toBe('HTTP_ABORTED');
    const third = settle(client.getJson(OPENSTATES_URL, anySchema));
    await vi.advanceTimersByTimeAsync(20_000);
    expect(successOf(fulfilledValue(await first)).meta.attempts).toBe(1);
    expect(successOf(fulfilledValue(await third)).meta.attempts).toBe(1);
    // Burst 1 at 10/min: the first leaves at 0, the aborted waiter's 6 s slot is reused by the third.
    expect(calls.map((call) => call.at - START)).toEqual([0, 6_000]);
    // Budget before limiter: three attempts took a slot, one of them never sent anything.
    expect(usages.map((usage) => usage.used)).toEqual([241, 242, 243]);
    expect(client.budgetUsage('v3.openstates.org')?.used).toBe(243);
  });

  it('the budget slot is taken before the rate-limit wait (onConsumed for the third request runs at T0)', async () => {
    const consumedAt: number[] = [];
    const { client, calls } = openStatesClient(() => void consumedAt.push(Date.now() - START));
    const all = [0, 1, 2].map(() => settle(client.getJson(OPENSTATES_URL, anySchema)));
    await vi.advanceTimersByTimeAsync(20_000);
    await Promise.all(all);
    expect(consumedAt).toEqual([0, 0, 0]);
    expect(calls.map((call) => call.at - START)).toEqual([0, 6_000, 12_000]);
  });
});

describe('AC7: rollover at each UTC midnight', () => {
  const NINE_PM_OCT_3 = Date.parse('2026-10-03T21:00:00.000Z');

  it('the design timeline: seed applies to the creation day only; exhaustion; recovery at 00:00:00.000Z; third day resets', async () => {
    vi.setSystemTime(Date.parse('2026-10-03T23:00:00.000Z'));
    const seen: DailyBudgetUsage[] = [];
    const { instance } = tracker({
      limit: 250,
      consumedToday: 240,
      onConsumed: (usage) => void seen.push(usage),
    });
    vi.setSystemTime(Date.parse('2026-10-03T23:30:00.000Z'));
    let usage = await instance.consume();
    expect(usage).toMatchObject({
      used: 241,
      utcDay: '2026-10-03',
      resetsAt: '2026-10-04T00:00:00.000Z',
    });
    for (let count = 242; count <= 250; count += 1) {
      vi.setSystemTime(Date.parse('2026-10-03T23:59:00.000Z'));
      usage = await instance.consume();
      expect(usage.used).toBe(count);
    }
    vi.setSystemTime(Date.parse('2026-10-03T23:59:59.999Z'));
    await expect(instance.consume()).rejects.toMatchObject({
      code: 'HTTP_DAILY_BUDGET_EXHAUSTED',
      used: 250,
      resetsAt: '2026-10-04T00:00:00.000Z',
    });
    expect(instance.usage()).toMatchObject({ used: 250, remaining: 0, utcDay: '2026-10-03' });

    vi.setSystemTime(Date.parse('2026-10-04T00:00:00.000Z'));
    expect(instance.usage()).toMatchObject({ used: 0, utcDay: '2026-10-04' });
    usage = await instance.consume();
    expect(usage).toMatchObject({
      used: 1,
      utcDay: '2026-10-04',
      resetsAt: '2026-10-05T00:00:00.000Z',
    });

    vi.setSystemTime(Date.parse('2026-10-04T23:59:59.999Z'));
    usage = await instance.consume();
    expect(usage).toMatchObject({ used: 2, utcDay: '2026-10-04' });

    vi.setSystemTime(Date.parse('2026-10-05T00:00:00.000Z'));
    usage = await instance.consume();
    expect(usage).toMatchObject({
      used: 1,
      utcDay: '2026-10-05',
      resetsAt: '2026-10-06T00:00:00.000Z',
    });
    // The persisted callbacks saw the day each attempt counted on.
    expect(
      seen.map((entry) => entry.utcDay).filter((day, index, all) => all.indexOf(day) === index),
    ).toEqual(['2026-10-03', '2026-10-04', '2026-10-05']);
  });

  it('a seed never leaks into a later day, even when the client sat idle across midnight', async () => {
    vi.setSystemTime(NINE_PM_OCT_3);
    const { instance } = tracker({ limit: 250, consumedToday: 249 });
    vi.setSystemTime(Date.parse('2026-10-04T03:00:00.000Z'));
    expect(instance.usage().used).toBe(0);
    expect((await instance.consume()).used).toBe(1);
  });

  it('a client run from 23:59:59.900Z across two midnights resets per day and reports the right utcDay at each step', async () => {
    vi.setSystemTime(Date.parse('2026-10-03T23:59:59.900Z'));
    const seen: DailyBudgetUsage[] = [];
    const fake = scriptedFetch(Array.from({ length: 12 }, () => respondJson('{}')));
    const recording = sleepRecordingClock();
    const client = createHttpClient({
      fetch: fake.fetch,
      clock: recording.clock,
      random: () => 0,
      hosts: { 'v3.openstates.org': { rateLimit: perSecond(1_000, 1_000), dailyBudget: 3 } },
      dailyBudgets: { 'v3.openstates.org': { onConsumed: (usage) => void seen.push(usage) } },
    });
    const get = async (): Promise<void> => {
      const settled = settle(client.getJson(OPENSTATES_URL, anySchema));
      await vi.advanceTimersByTimeAsync(0);
      await settled;
    };
    // Day 1: two requests before midnight, one more at the last millisecond.
    await get();
    await vi.advanceTimersByTimeAsync(50);
    await get();
    vi.setSystemTime(Date.parse('2026-10-03T23:59:59.999Z'));
    await get();
    expect(client.budgetUsage('v3.openstates.org')).toMatchObject({
      used: 3,
      remaining: 0,
      utcDay: '2026-10-03',
    });
    // The 4th is refused on day 1.
    const refused = settle(client.getJson(OPENSTATES_URL, anySchema));
    await vi.advanceTimersByTimeAsync(0);
    expect(rejectionOf(await refused)).toBeInstanceOf(HttpDailyBudgetExhaustedError);
    // Day 2 starts: the count resets.
    vi.setSystemTime(Date.parse('2026-10-04T00:00:00.000Z'));
    expect(client.budgetUsage('v3.openstates.org')).toMatchObject({
      used: 0,
      remaining: 3,
      utcDay: '2026-10-04',
    });
    await get();
    await get();
    vi.setSystemTime(Date.parse('2026-10-04T23:59:59.999Z'));
    await get();
    // Day 2 is spent too.
    const refusedAgain = settle(client.getJson(OPENSTATES_URL, anySchema));
    await vi.advanceTimersByTimeAsync(0);
    expect(rejectionOf(await refusedAgain)).toBeInstanceOf(HttpDailyBudgetExhaustedError);
    // Day 3.
    vi.setSystemTime(Date.parse('2026-10-05T00:00:00.000Z'));
    await get();
    expect(seen.map((usage) => `${usage.utcDay}#${usage.used}`)).toEqual([
      '2026-10-03#1',
      '2026-10-03#2',
      '2026-10-03#3',
      '2026-10-04#1',
      '2026-10-04#2',
      '2026-10-04#3',
      '2026-10-05#1',
    ]);
    for (const usage of seen) {
      expect(usage.resetsAt.slice(0, 10)).not.toBe(usage.utcDay);
    }
  });

  it('documents the ordering consequence: a slot taken just before midnight counts on that day even if the fetch leaves after midnight', async () => {
    vi.setSystemTime(Date.parse('2026-10-03T23:59:57.000Z'));
    const seen: DailyBudgetUsage[] = [];
    const fake = scriptedFetch([respondJson('{}'), respondJson('{}')]);
    const recording = sleepRecordingClock();
    const client = createHttpClient({
      fetch: fake.fetch,
      clock: recording.clock,
      random: () => 0,
      dailyBudgets: { 'v3.openstates.org': { onConsumed: (usage) => void seen.push(usage) } },
    });
    const first = settle(client.getJson(OPENSTATES_URL, anySchema));
    const second = settle(client.getJson(OPENSTATES_URL, anySchema));
    await vi.advanceTimersByTimeAsync(10_000);
    await Promise.all([first, second]);
    expect(seen.map((usage) => usage.utcDay)).toEqual(['2026-10-03', '2026-10-03']);
    expect(fake.calls[1]?.at).toBe(Date.parse('2026-10-04T00:00:03.000Z'));
  });
});
