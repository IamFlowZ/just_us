import { getEventListeners } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createLogger } from '../logging/create-logger.js';
import { type Clock, systemClock } from './clock.js';
import type { DailyBudgetUsage } from './daily-budget.js';
import {
  createDailyBudgetTracker,
  type DailyBudgetPersistence,
  LATE_BUDGET_PERSISTENCE_FAILURE_LOG_MESSAGE,
} from './daily-budget-tracker.js';
import { HttpDailyBudgetExhaustedError } from './http-errors.js';
import { logCapture, rejectionOf, settle } from './testing/fake-http.js';

const SILENT_LOGGER = createLogger({ level: 'silent', destination: { write: () => undefined } });
const OPEN_STATES = 'v3.openstates.org';

function fixedClock(initialNow: number): Clock & { readonly setNow: (now: number) => void } {
  let now = initialNow;
  return {
    now: () => now,
    sleep: () => Promise.resolve(),
    setNow: (next: number): void => {
      now = next;
    },
  };
}

const NOON = Date.parse('2026-09-27T12:00:00.000Z');

describe('createDailyBudgetTracker: persistence hooks', () => {
  it('starts from the consumed-today seed and reports each consumption', async () => {
    const reported: DailyBudgetUsage[] = [];
    const tracker = createDailyBudgetTracker({
      host: OPEN_STATES,
      limit: 250,
      clock: fixedClock(NOON),
      logger: SILENT_LOGGER,
      persistence: { consumedToday: 248, onConsumed: (usage) => void reported.push(usage) },
    });
    expect(tracker.usage()).toMatchObject({ used: 248, remaining: 2 });
    await tracker.consume();
    await tracker.consume();
    expect(reported.map((usage) => usage.used)).toEqual([249, 250]);
    const exhausted = await tracker.consume().catch((error: unknown) => error);
    expect(exhausted).toBeInstanceOf(HttpDailyBudgetExhaustedError);
    expect(exhausted).toMatchObject({
      code: 'HTTP_DAILY_BUDGET_EXHAUSTED',
      host: OPEN_STATES,
      limit: 250,
      used: 250,
      resetsAt: '2026-09-28T00:00:00.000Z',
    });
    expect(reported).toHaveLength(2);
  });

  it('awaits an async callback and fails the consumption when it rejects', async () => {
    const tracker = createDailyBudgetTracker({
      host: OPEN_STATES,
      limit: 10,
      clock: fixedClock(NOON),
      logger: SILENT_LOGGER,
      persistence: { onConsumed: () => Promise.reject(new Error('progress row write failed')) },
    });
    await expect(tracker.consume()).rejects.toThrow('progress row write failed');
  });

  it('forgets the seed when the UTC day rolls over', async () => {
    const clock = fixedClock(NOON);
    const tracker = createDailyBudgetTracker({
      host: OPEN_STATES,
      limit: 250,
      clock,
      logger: SILENT_LOGGER,
      persistence: { consumedToday: 250 },
    });
    await expect(tracker.consume()).rejects.toBeInstanceOf(HttpDailyBudgetExhaustedError);
    clock.setNow(Date.parse('2026-09-28T00:00:00.000Z'));
    expect(tracker.usage()).toMatchObject({ used: 0, remaining: 250, utcDay: '2026-09-28' });
    await expect(tracker.consume()).resolves.toMatchObject({ used: 1, utcDay: '2026-09-28' });
  });

  it('rejects a seed that is not a non-negative integer', () => {
    for (const consumedToday of [-1, 1.5, Number.NaN]) {
      expect(() =>
        createDailyBudgetTracker({
          host: OPEN_STATES,
          limit: 250,
          clock: fixedClock(NOON),
          logger: SILENT_LOGGER,
          persistence: { consumedToday },
        }),
      ).toThrow(RangeError);
    }
  });
});

describe('createDailyBudgetTracker: consume(signal) never outlives an abort (M1-12 AC3)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOON);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  /** A tracker whose onConsumed is `onConsumed`, seeded with 240 by default, logging into a capture. */
  function trackerWith(onConsumed: DailyBudgetPersistence['onConsumed'], consumedToday = 240) {
    const logs = logCapture();
    const calls: DailyBudgetUsage[] = [];
    const tracker = createDailyBudgetTracker({
      host: OPEN_STATES,
      limit: 250,
      clock: systemClock,
      logger: createLogger({ destination: logs.destination, level: 'trace' }),
      persistence: {
        consumedToday,
        onConsumed: (usage) => {
          calls.push(usage);
          return onConsumed?.(usage);
        },
      },
    });
    return { tracker, logs, calls };
  }

  /** A callback that settles only when the test says so (a stalled database write). */
  function deferredWrite() {
    let settleWrite: { resolve: () => void; reject: (error: Error) => void } | undefined;
    const write = (): Promise<void> =>
      new Promise<void>((resolve, reject) => {
        settleWrite = { resolve, reject };
      });
    return {
      write,
      resolve: (): void => settleWrite?.resolve(),
      reject: (error: Error): void => settleWrite?.reject(error),
    };
  }

  it('rejects with the reason of an already-aborted signal and counts nothing', async () => {
    const { tracker, calls } = trackerWith(() => undefined);
    const controller = new AbortController();
    const reason = new Error('SIGINT');
    controller.abort(reason);
    expect(rejectionOf(await settle(tracker.consume(controller.signal)))).toBe(reason);
    expect(tracker.usage().used).toBe(240);
    expect(calls).toEqual([]);
  });

  it('ends at the abort while onConsumed hangs, and keeps the slot (no refund)', async () => {
    const stalled = deferredWrite();
    const { tracker, calls } = trackerWith(stalled.write);
    const controller = new AbortController();
    const reason = new Error('SIGINT');
    let settledAt: number | null = null;
    const consumed = settle(tracker.consume(controller.signal)).then((outcome) => {
      settledAt = Date.now();
      return outcome;
    });
    setTimeout(() => controller.abort(reason), 3_000);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(rejectionOf(await consumed)).toBe(reason);
    expect(settledAt).toBe(NOON + 3_000);
    expect(calls.map((usage) => usage.used)).toEqual([241]);
    expect(tracker.usage().used).toBe(241);
  });

  it('logs a late onConsumed rejection once at error, never leaving it unhandled', async () => {
    const stalled = deferredWrite();
    const { tracker, logs } = trackerWith(stalled.write);
    const controller = new AbortController();
    const consumed = settle(tracker.consume(controller.signal));
    await vi.advanceTimersByTimeAsync(3_000);
    controller.abort(new Error('SIGINT'));
    rejectionOf(await consumed);
    expect(logs.records()).toEqual([]);
    await vi.advanceTimersByTimeAsync(27_000);
    stalled.reject(new Error('connection reset'));
    await vi.advanceTimersByTimeAsync(0);
    expect(logs.records()).toEqual([
      expect.objectContaining({
        level: 50,
        msg: LATE_BUDGET_PERSISTENCE_FAILURE_LOG_MESSAGE,
        host: OPEN_STATES,
        usage: expect.objectContaining({ used: 241, utcDay: '2026-09-27' }),
        err: expect.objectContaining({ message: 'connection reset' }),
      }),
    ]);
  });

  it('logs nothing when the stalled onConsumed later resolves', async () => {
    const stalled = deferredWrite();
    const { tracker, logs } = trackerWith(stalled.write);
    const controller = new AbortController();
    const consumed = settle(tracker.consume(controller.signal));
    controller.abort(new Error('SIGINT'));
    rejectionOf(await consumed);
    stalled.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(logs.records()).toEqual([]);
  });

  it('rejects with the callback error when onConsumed fails before any abort, and still counts', async () => {
    const failure = new Error('ingest_runs write failed');
    const { tracker, logs } = trackerWith(() => Promise.reject(failure));
    const controller = new AbortController();
    expect(rejectionOf(await settle(tracker.consume(controller.signal)))).toBe(failure);
    expect(tracker.usage().used).toBe(241);
    controller.abort(new Error('SIGINT'));
    await vi.advanceTimersByTimeAsync(0);
    expect(logs.records()).toEqual([]);
  });

  it('propagates a synchronous throw from the callback, as before M1-12', async () => {
    const failure = new Error('bad persistence wiring');
    const { tracker } = trackerWith(() => {
      throw failure;
    });
    expect(rejectionOf(await settle(tracker.consume(new AbortController().signal)))).toBe(failure);
    expect(tracker.usage().used).toBe(241);
  });

  it('awaits onConsumed fully without a signal', async () => {
    const stalled = deferredWrite();
    const { tracker } = trackerWith(stalled.write);
    let settled = false;
    const consumed = tracker.consume().then((usage) => {
      settled = true;
      return usage;
    });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(settled).toBe(false);
    stalled.resolve();
    await expect(consumed).resolves.toMatchObject({ used: 241 });
  });

  it('removes its abort listener: 100 consumes on one long-lived signal, then an abort, reject and log nothing', async () => {
    const { tracker, logs } = trackerWith(() => Promise.resolve(), 0);
    const controller = new AbortController();
    const outcomes = await Promise.all(
      Array.from({ length: 100 }, () => settle(tracker.consume(controller.signal))),
    );
    expect(outcomes.every((outcome) => outcome.status === 'fulfilled')).toBe(true);
    expect(getEventListeners(controller.signal, 'abort')).toHaveLength(0);
    controller.abort(new Error('SIGINT'));
    await vi.advanceTimersByTimeAsync(0);
    expect(logs.records()).toEqual([]);
    expect(tracker.usage().used).toBe(100);
  });
});

describe('createDailyBudgetTracker: a run that crosses two UTC midnights (M1-12 AC7)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('counts each day on its own: 250 a day, the seed on the creation day only', async () => {
    vi.setSystemTime(Date.parse('2026-10-03T23:00:00.000Z'));
    const reported: DailyBudgetUsage[] = [];
    const tracker = createDailyBudgetTracker({
      host: OPEN_STATES,
      limit: 250,
      clock: systemClock,
      logger: SILENT_LOGGER,
      persistence: { consumedToday: 240, onConsumed: (usage) => void reported.push(usage) },
    });

    vi.setSystemTime(Date.parse('2026-10-03T23:30:00.000Z'));
    expect(await tracker.consume()).toEqual({
      host: OPEN_STATES,
      utcDay: '2026-10-03',
      limit: 250,
      used: 241,
      remaining: 9,
      resetsAt: '2026-10-04T00:00:00.000Z',
    });
    for (let request = 0; request < 9; request += 1) {
      await tracker.consume();
    }
    vi.setSystemTime(Date.parse('2026-10-03T23:59:59.999Z'));
    expect(rejectionOf(await settle(tracker.consume()))).toMatchObject({
      used: 250,
      resetsAt: '2026-10-04T00:00:00.000Z',
    });

    vi.setSystemTime(Date.parse('2026-10-04T00:00:00.000Z'));
    expect(await tracker.consume()).toEqual({
      host: OPEN_STATES,
      utcDay: '2026-10-04',
      limit: 250,
      used: 1,
      remaining: 249,
      resetsAt: '2026-10-05T00:00:00.000Z',
    });
    vi.setSystemTime(Date.parse('2026-10-04T23:59:59.999Z'));
    expect(await tracker.consume()).toMatchObject({ utcDay: '2026-10-04', used: 2 });

    vi.setSystemTime(Date.parse('2026-10-05T00:00:00.000Z'));
    expect(await tracker.consume()).toMatchObject({
      utcDay: '2026-10-05',
      used: 1,
      resetsAt: '2026-10-06T00:00:00.000Z',
    });
    expect(tracker.usage()).toMatchObject({ utcDay: '2026-10-05', used: 1, remaining: 249 });

    expect(reported.map((usage) => [usage.utcDay, usage.used])).toEqual([
      ...Array.from({ length: 10 }, (_, index) => ['2026-10-03', 241 + index]),
      ['2026-10-04', 1],
      ['2026-10-04', 2],
      ['2026-10-05', 1],
    ]);
  });

  it('reads a counter from an earlier day as unused without counting anything', () => {
    vi.setSystemTime(Date.parse('2026-10-03T12:00:00.000Z'));
    const tracker = createDailyBudgetTracker({
      host: OPEN_STATES,
      limit: 250,
      clock: systemClock,
      logger: SILENT_LOGGER,
      persistence: { consumedToday: 200 },
    });
    vi.setSystemTime(Date.parse('2026-10-05T08:00:00.000Z'));
    expect(tracker.usage()).toEqual({
      host: OPEN_STATES,
      utcDay: '2026-10-05',
      limit: 250,
      used: 0,
      remaining: 250,
      resetsAt: '2026-10-06T00:00:00.000Z',
    });
  });
});
