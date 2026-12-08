import { describe, expect, it } from 'vitest';
import {
  type DailyBudgetState,
  describeDailyBudgetUsage,
  nextUtcMidnight,
  takeFromDailyBudget,
  utcDayKey,
} from './daily-budget.js';

const NOON = Date.parse('2026-09-27T12:00:00.000Z');
const NEXT_MIDNIGHT = Date.parse('2026-09-28T00:00:00.000Z');

describe('utcDayKey / nextUtcMidnight', () => {
  it('keys by UTC date and finds the next 00:00 UTC', () => {
    expect(utcDayKey(NOON)).toBe('2026-09-27');
    expect(utcDayKey(NEXT_MIDNIGHT - 1)).toBe('2026-09-27');
    expect(utcDayKey(NEXT_MIDNIGHT)).toBe('2026-09-28');
    expect(nextUtcMidnight(NOON)).toBe(NEXT_MIDNIGHT);
    expect(nextUtcMidnight(NEXT_MIDNIGHT)).toBe(Date.parse('2026-09-29T00:00:00.000Z'));
    expect(nextUtcMidnight(Date.parse('2026-12-31T23:59:59.999Z'))).toBe(
      Date.parse('2027-01-01T00:00:00.000Z'),
    );
  });
});

describe('takeFromDailyBudget', () => {
  it('allows 250 requests and refuses the 251st until the next UTC midnight', () => {
    let state: DailyBudgetState = { dayKey: utcDayKey(NOON), used: 0 };
    for (let request = 1; request <= 250; request += 1) {
      const taken = takeFromDailyBudget(state, 250, NOON);
      if (!taken.ok) {
        throw new Error(`request ${request} was refused`);
      }
      state = taken.value;
    }
    expect(state.used).toBe(250);
    const refused = takeFromDailyBudget(state, 250, NOON);
    expect(refused).toEqual({ ok: false, error: { used: 250, resetsAt: NEXT_MIDNIGHT } });
  });

  it('rolls the counter over at midnight UTC', () => {
    const exhausted: DailyBudgetState = { dayKey: '2026-09-27', used: 250 };
    expect(takeFromDailyBudget(exhausted, 250, NEXT_MIDNIGHT - 1).ok).toBe(false);
    expect(takeFromDailyBudget(exhausted, 250, NEXT_MIDNIGHT)).toEqual({
      ok: true,
      value: { dayKey: '2026-09-28', used: 1 },
    });
  });

  it('refuses everything with a zero budget', () => {
    expect(takeFromDailyBudget({ dayKey: '2026-09-27', used: 0 }, 0, NOON).ok).toBe(false);
  });
});

describe('describeDailyBudgetUsage', () => {
  it('reports today’s usage and reads an earlier day as unused', () => {
    const state: DailyBudgetState = { dayKey: '2026-09-27', used: 40 };
    expect(describeDailyBudgetUsage('v3.openstates.org', state, 250, NOON)).toEqual({
      host: 'v3.openstates.org',
      utcDay: '2026-09-27',
      limit: 250,
      used: 40,
      remaining: 210,
      resetsAt: '2026-09-28T00:00:00.000Z',
    });
    expect(describeDailyBudgetUsage('v3.openstates.org', state, 250, NEXT_MIDNIGHT)).toMatchObject({
      used: 0,
      remaining: 250,
    });
    expect(
      describeDailyBudgetUsage('h', { dayKey: '2026-09-27', used: 300 }, 250, NOON).remaining,
    ).toBe(0);
  });

  it('dates the usage by the UTC day of `now`, on either side of midnight (M1-12)', () => {
    const state: DailyBudgetState = { dayKey: '2026-09-27', used: 40 };
    expect(describeDailyBudgetUsage('h', state, 250, NEXT_MIDNIGHT - 1)).toMatchObject({
      utcDay: '2026-09-27',
      used: 40,
      resetsAt: '2026-09-28T00:00:00.000Z',
    });
    expect(describeDailyBudgetUsage('h', state, 250, NEXT_MIDNIGHT)).toMatchObject({
      utcDay: '2026-09-28',
      used: 0,
      resetsAt: '2026-09-29T00:00:00.000Z',
    });
  });
});
