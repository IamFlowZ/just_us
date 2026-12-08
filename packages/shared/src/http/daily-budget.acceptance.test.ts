import { describe, expect, it } from 'vitest';
import {
  describeDailyBudgetUsage,
  nextUtcMidnight,
  takeFromDailyBudget,
  utcDayKey,
} from './daily-budget.js';

const DAY_ONE = Date.UTC(2026, 8, 26, 12, 0, 0); // 2026-09-26T12:00:00Z
const DAY_ONE_END = Date.UTC(2026, 8, 26, 23, 59, 59, 999);
const DAY_TWO_START = Date.UTC(2026, 8, 27, 0, 0, 0);

describe('utcDayKey / nextUtcMidnight', () => {
  it('formats the UTC calendar date', () => {
    expect(utcDayKey(DAY_ONE)).toBe('2026-09-26');
    expect(utcDayKey(DAY_ONE_END)).toBe('2026-09-26');
    expect(utcDayKey(DAY_TWO_START)).toBe('2026-09-27');
  });

  it('returns the epoch ms of the next UTC midnight strictly after `now`', () => {
    expect(nextUtcMidnight(DAY_ONE)).toBe(DAY_TWO_START);
    // One millisecond before midnight still resolves to that same midnight.
    expect(nextUtcMidnight(DAY_ONE_END)).toBe(DAY_TWO_START);
    // Exactly at midnight, the *next* midnight is one day further.
    expect(nextUtcMidnight(DAY_TWO_START)).toBe(Date.UTC(2026, 8, 28, 0, 0, 0));
  });
});

describe('takeFromDailyBudget — Open States 250/day (design §3.7)', () => {
  it('counts up from a fresh state', () => {
    const first = takeFromDailyBudget({ dayKey: utcDayKey(DAY_ONE), used: 0 }, 250, DAY_ONE);
    expect(first).toEqual({ ok: true, value: { dayKey: '2026-09-26', used: 1 } });
  });

  it('the 251st request on the same UTC day is rejected with the reset time', () => {
    const state = { dayKey: utcDayKey(DAY_ONE), used: 250 };
    const result = takeFromDailyBudget(state, 250, DAY_ONE);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toEqual({ used: 250, resetsAt: DAY_TWO_START });
    }
  });

  it('rolls the counter over when the UTC day changes, even if `used` is still at the limit', () => {
    const exhaustedYesterday = { dayKey: '2026-09-25', used: 250 };
    const result = takeFromDailyBudget(exhaustedYesterday, 250, DAY_ONE);
    expect(result).toEqual({ ok: true, value: { dayKey: '2026-09-26', used: 1 } });
  });

  it('every attempt counts, including ones that will go on to be retried', () => {
    let state = { dayKey: utcDayKey(DAY_ONE), used: 0 };
    for (let i = 0; i < 5; i += 1) {
      const result = takeFromDailyBudget(state, 250, DAY_ONE);
      if (!result.ok) {
        throw new Error('unexpected exhaustion');
      }
      state = result.value;
    }
    expect(state.used).toBe(5);
  });

  it('is pure: does not mutate its input state', () => {
    const state = Object.freeze({ dayKey: utcDayKey(DAY_ONE), used: 0 });
    takeFromDailyBudget(state, 250, DAY_ONE);
    expect(state.used).toBe(0);
  });
});

describe('describeDailyBudgetUsage', () => {
  it('reports used/remaining/resetsAt for the current UTC day', () => {
    const usage = describeDailyBudgetUsage(
      'v3.openstates.org',
      { dayKey: utcDayKey(DAY_ONE), used: 37 },
      250,
      DAY_ONE,
    );
    expect(usage).toEqual({
      host: 'v3.openstates.org',
      utcDay: '2026-09-26',
      limit: 250,
      used: 37,
      remaining: 213,
      resetsAt: new Date(DAY_TWO_START).toISOString(),
    });
  });

  it('reads a counter from an earlier UTC day as zero used, not stale', () => {
    const usage = describeDailyBudgetUsage(
      'v3.openstates.org',
      { dayKey: '2020-01-01', used: 250 },
      250,
      DAY_ONE,
    );
    expect(usage.used).toBe(0);
    expect(usage.remaining).toBe(250);
  });

  it('never reports negative remaining even if used somehow exceeds the limit', () => {
    const usage = describeDailyBudgetUsage(
      'v3.openstates.org',
      { dayKey: utcDayKey(DAY_ONE), used: 999 },
      250,
      DAY_ONE,
    );
    expect(usage.remaining).toBe(0);
  });
});
