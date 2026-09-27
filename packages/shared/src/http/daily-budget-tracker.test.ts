import { describe, expect, it } from 'vitest';
import type { Clock } from './clock.js';
import type { DailyBudgetUsage } from './daily-budget.js';
import { createDailyBudgetTracker } from './daily-budget-tracker.js';
import { HttpDailyBudgetExhaustedError } from './http-errors.js';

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
      host: 'v3.openstates.org',
      limit: 250,
      clock: fixedClock(NOON),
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
      host: 'v3.openstates.org',
      limit: 250,
      used: 250,
      resetsAt: '2026-09-28T00:00:00.000Z',
    });
    expect(reported).toHaveLength(2);
  });

  it('awaits an async callback and fails the consumption when it rejects', async () => {
    const tracker = createDailyBudgetTracker({
      host: 'v3.openstates.org',
      limit: 10,
      clock: fixedClock(NOON),
      persistence: { onConsumed: () => Promise.reject(new Error('progress row write failed')) },
    });
    await expect(tracker.consume()).rejects.toThrow('progress row write failed');
  });

  it('forgets the seed when the UTC day rolls over', async () => {
    const clock = fixedClock(NOON);
    const tracker = createDailyBudgetTracker({
      host: 'v3.openstates.org',
      limit: 250,
      clock,
      persistence: { consumedToday: 250 },
    });
    await expect(tracker.consume()).rejects.toBeInstanceOf(HttpDailyBudgetExhaustedError);
    clock.setNow(Date.parse('2026-09-28T00:00:00.000Z'));
    expect(tracker.usage()).toMatchObject({ used: 0, remaining: 250 });
    await expect(tracker.consume()).resolves.toMatchObject({ used: 1 });
  });

  it('rejects a seed that is not a non-negative integer', () => {
    for (const consumedToday of [-1, 1.5, Number.NaN]) {
      expect(() =>
        createDailyBudgetTracker({
          host: 'v3.openstates.org',
          limit: 250,
          clock: fixedClock(NOON),
          persistence: { consumedToday },
        }),
      ).toThrow(RangeError);
    }
  });
});
