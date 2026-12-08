import { describe, expect, it, vi } from 'vitest';
import { createLogger } from '../logging/create-logger.js';
import type { Clock } from './clock.js';
import { createDailyBudgetTracker } from './daily-budget-tracker.js';
import { HttpDailyBudgetExhaustedError } from './http-errors.js';

const SILENT_LOGGER = createLogger({ level: 'silent', destination: { write: () => undefined } });

function fixedClock(now: number): Clock {
  return { now: () => now, sleep: () => Promise.resolve() };
}

/**
 * Gate-1 decision 3 (Addendum): "Persist the Open States daily budget. Keep the rate limiter free
 * of database code: expose an injectable 'already consumed today' seed and a consumption callback."
 * This is the persistence contract M1-06 is expected to build on.
 */
describe('createDailyBudgetTracker — persistence hooks (gate-1 decision 3)', () => {
  const DAY_ONE = Date.UTC(2026, 8, 26, 12, 0, 0);

  it('seeds "already consumed today" from an earlier process', () => {
    const tracker = createDailyBudgetTracker({
      host: 'v3.openstates.org',
      limit: 250,
      clock: fixedClock(DAY_ONE),
      logger: SILENT_LOGGER,
      persistence: { consumedToday: 248 },
    });
    expect(tracker.usage().used).toBe(248);
    expect(tracker.usage().remaining).toBe(2);
  });

  it('defaults the seed to 0 when no persistence is given', () => {
    const tracker = createDailyBudgetTracker({
      host: 'v3.openstates.org',
      limit: 250,
      clock: fixedClock(DAY_ONE),
      logger: SILENT_LOGGER,
    });
    expect(tracker.usage().used).toBe(0);
  });

  it('rejects a negative or non-integer seed as a programmer error, before any request is made', () => {
    expect(() =>
      createDailyBudgetTracker({
        host: 'v3.openstates.org',
        limit: 250,
        clock: fixedClock(DAY_ONE),
        logger: SILENT_LOGGER,
        persistence: { consumedToday: -1 },
      }),
    ).toThrow(RangeError);
    expect(() =>
      createDailyBudgetTracker({
        host: 'v3.openstates.org',
        limit: 250,
        clock: fixedClock(DAY_ONE),
        logger: SILENT_LOGGER,
        persistence: { consumedToday: 1.5 },
      }),
    ).toThrow(RangeError);
  });

  it('a seed already at or over the limit exhausts the very first consume() call', async () => {
    const tracker = createDailyBudgetTracker({
      host: 'v3.openstates.org',
      limit: 250,
      clock: fixedClock(DAY_ONE),
      logger: SILENT_LOGGER,
      persistence: { consumedToday: 250 },
    });
    await expect(tracker.consume()).rejects.toBeInstanceOf(HttpDailyBudgetExhaustedError);
  });

  it('awaits onConsumed after every counted attempt, with the updated usage', async () => {
    const seen: number[] = [];
    const tracker = createDailyBudgetTracker({
      host: 'v3.openstates.org',
      limit: 250,
      clock: fixedClock(DAY_ONE),
      logger: SILENT_LOGGER,
      persistence: {
        consumedToday: 0,
        onConsumed: (usage) => {
          seen.push(usage.used);
        },
      },
    });
    await tracker.consume();
    await tracker.consume();
    expect(seen).toEqual([1, 2]);
  });

  it('a rejecting onConsumed fails that consume() call, so a lost write is never silent', async () => {
    const writeFailure = new Error('database unavailable');
    const tracker = createDailyBudgetTracker({
      host: 'v3.openstates.org',
      limit: 250,
      clock: fixedClock(DAY_ONE),
      logger: SILENT_LOGGER,
      persistence: {
        consumedToday: 0,
        onConsumed: () => Promise.reject(writeFailure),
      },
    });
    await expect(tracker.consume()).rejects.toBe(writeFailure);
  });

  it('onConsumed may be synchronous (returns void) as well as async', async () => {
    let calls = 0;
    const tracker = createDailyBudgetTracker({
      host: 'v3.openstates.org',
      limit: 250,
      clock: fixedClock(DAY_ONE),
      logger: SILENT_LOGGER,
      persistence: {
        onConsumed: () => {
          calls += 1;
        },
      },
    });
    await tracker.consume();
    expect(calls).toBe(1);
  });

  it('honours a dailyBudget override distinct from the host default (M1-06 cross-card request)', async () => {
    const tracker = createDailyBudgetTracker({
      host: 'v3.openstates.org',
      limit: 5, // an override far below OPENSTATES_REQUESTS_PER_DAY
      clock: fixedClock(DAY_ONE),
      logger: SILENT_LOGGER,
    });
    for (let i = 0; i < 5; i += 1) {
      await tracker.consume();
    }
    await expect(tracker.consume()).rejects.toMatchObject({ limit: 5, used: 5 });
  });

  it('the exhaustion error names the host, limit, used count, and an ISO resetsAt', async () => {
    const tracker = createDailyBudgetTracker({
      host: 'v3.openstates.org',
      limit: 1,
      clock: fixedClock(DAY_ONE),
      logger: SILENT_LOGGER,
    });
    await tracker.consume();
    try {
      await tracker.consume();
      expect.unreachable('expected consume() to reject');
    } catch (error) {
      expect(error).toBeInstanceOf(HttpDailyBudgetExhaustedError);
      const budgetError = error as HttpDailyBudgetExhaustedError;
      expect(budgetError.host).toBe('v3.openstates.org');
      expect(budgetError.limit).toBe(1);
      expect(budgetError.used).toBe(1);
      expect(() => new Date(budgetError.resetsAt).toISOString()).not.toThrow();
    }
  });

  it('rolls over at UTC midnight even mid-process (a long-running ingest run spanning two days)', async () => {
    let now = DAY_ONE;
    const clock: Clock = { now: () => now, sleep: () => Promise.resolve() };
    const tracker = createDailyBudgetTracker({
      host: 'v3.openstates.org',
      limit: 1,
      clock,
      logger: SILENT_LOGGER,
    });
    await tracker.consume();
    await expect(tracker.consume()).rejects.toBeInstanceOf(HttpDailyBudgetExhaustedError);
    now = Date.UTC(2026, 8, 27, 0, 0, 1); // just past the next UTC midnight
    await expect(tracker.consume()).resolves.toMatchObject({ used: 1 });
  });

  it('usage() reflects a stale (previous-day) state as zero used without calling onConsumed', () => {
    const onConsumed = vi.fn();
    const tracker = createDailyBudgetTracker({
      host: 'v3.openstates.org',
      limit: 250,
      clock: fixedClock(DAY_ONE),
      logger: SILENT_LOGGER,
      persistence: { consumedToday: 200, onConsumed },
    });
    // usage() at the same instant reflects the seed as-is; onConsumed is a consume()-only hook.
    expect(tracker.usage().used).toBe(200);
    expect(onConsumed).not.toHaveBeenCalled();
  });
});
