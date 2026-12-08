import { err, ok, type Result } from '../result.js';

const ISO_DATE_LENGTH = 'YYYY-MM-DD'.length;

/** Requests used on one UTC day. Pure data. */
export interface DailyBudgetState {
  /** 'YYYY-MM-DD' in UTC. */
  readonly dayKey: string;
  readonly used: number;
}

/** Live view of a host's daily budget, for run reports and persistence hooks. */
export interface DailyBudgetUsage {
  readonly host: string;
  /** M1-12. The UTC day ('YYYY-MM-DD') this count belongs to: the day the consumption was counted on. */
  readonly utcDay: string;
  readonly limit: number;
  readonly used: number;
  readonly remaining: number;
  /** ISO-8601 instant of the next 00:00 UTC. */
  readonly resetsAt: string;
}

/** Why a request could not be counted: the budget is used up until `resetsAt` (epoch ms). */
export interface DailyBudgetExhaustion {
  readonly used: number;
  readonly resetsAt: number;
}

/** 'YYYY-MM-DD' of `now` in UTC (Open States resets its day bucket at 00:00 UTC). */
export function utcDayKey(now: number): string {
  return new Date(now).toISOString().slice(0, ISO_DATE_LENGTH);
}

/** Epoch ms of the first 00:00 UTC strictly after `now`. */
export function nextUtcMidnight(now: number): number {
  const date = new Date(now);
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() + 1);
}

function usedToday(state: DailyBudgetState, now: number): number {
  return state.dayKey === utcDayKey(now) ? state.used : 0;
}

/**
 * Counts one request. Rolls the counter when the UTC day changes; Err when `used >= limit`. Every
 * attempt (including retries) counts.
 */
export function takeFromDailyBudget(
  state: DailyBudgetState,
  limit: number,
  now: number,
): Result<DailyBudgetState, DailyBudgetExhaustion> {
  const used = usedToday(state, now);
  if (used >= limit) {
    return err(Object.freeze({ used, resetsAt: nextUtcMidnight(now) }));
  }
  return ok(Object.freeze({ dayKey: utcDayKey(now), used: used + 1 }));
}

/**
 * The usage view of `state` as of `now` (a counter from an earlier day reads as 0 used), on the UTC
 * day of `now`.
 */
export function describeDailyBudgetUsage(
  host: string,
  state: DailyBudgetState,
  limit: number,
  now: number,
): DailyBudgetUsage {
  const used = usedToday(state, now);
  return Object.freeze({
    host,
    utcDay: utcDayKey(now),
    limit,
    used,
    remaining: Math.max(0, limit - used),
    resetsAt: new Date(nextUtcMidnight(now)).toISOString(),
  });
}
