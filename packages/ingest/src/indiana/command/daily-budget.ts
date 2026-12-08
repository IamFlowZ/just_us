/**
 * The Open States daily request budget across processes (design §3.11, §4.6): what earlier runs
 * spent today (UTC) seeds the HTTP client's per-host budget, and running out, or the server's own
 * 429 persisting across a minute-window wait (M1-13 U1), is a clean stop rather than a failure.
 */
import {
  HttpDailyBudgetExhaustedError,
  nextUtcMidnight,
  OPENSTATES_REQUESTS_PER_DAY,
} from '@just-us/shared';
import { OpenStatesRateLimitPersistedError } from '../errors.js';

/** Today's budget as the run starts. */
export interface DailyBudgetPlan {
  /** OPENSTATES_REQUESTS_PER_DAY (250) unless overridden. */
  readonly limit: number;
  /** Σ apiRequests of today's (UTC) Open States runs. */
  readonly usedBeforeRun: number;
  readonly remaining: number;
  /** ISO instant of the next 00:00 UTC, when Open States resets its day bucket. */
  readonly resetsAt: string;
}

/** 00:00 UTC of `now`'s day: runs started at or after it count against today's budget. */
export function startOfUtcDay(now: Date): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
}

/** remaining = max(0, limit − used). Pure. */
export function planDailyBudget(
  usedBeforeRun: number,
  now: Date,
  limit: number = OPENSTATES_REQUESTS_PER_DAY,
): DailyBudgetPlan {
  if (!Number.isInteger(usedBeforeRun) || usedBeforeRun < 0) {
    throw new RangeError(
      `planDailyBudget: usedBeforeRun must be an integer >= 0, got ${usedBeforeRun}`,
    );
  }
  return {
    limit,
    usedBeforeRun,
    remaining: Math.max(0, limit - usedBeforeRun),
    resetsAt: new Date(nextUtcMidnight(now.getTime())).toISOString(),
  };
}

/**
 * Requests left today as this process sees them: the plan's `remaining` minus this process's
 * requests today; once the plan's UTC day has ended under a long run, the full limit minus the
 * requests since midnight (the plan's `usedBeforeRun` belonged to the day before). Pure.
 */
export function remainingRequestsToday(
  plan: DailyBudgetPlan,
  requestsToday: number,
  now: Date,
): number {
  const planDayEnded = now.getTime() >= Date.parse(plan.resetsAt);
  return Math.max(0, (planDayEnded ? plan.limit : plan.remaining) - requestsToday);
}

/** Why the run stopped early and cleanly. */
export type IngestStop =
  /** Our counter is spent; no request was sent. */
  | { readonly kind: 'client-daily-budget'; readonly resetsAt: string }
  /** Open States refused a request again after a minute-window wait (OpenStatesRateLimitPersistedError). */
  | { readonly kind: 'server-daily-quota'; readonly endpoint: string };

/**
 * A stop for our exhausted daily counter (HttpDailyBudgetExhaustedError) or for Open States'
 * persisting 429 (OpenStatesRateLimitPersistedError); null for every other error, which is then a
 * failure. A raw HttpRetryExhaustedError on 429 is no longer a stop: the client converts every such
 * exhaustion, so one reaching here bypassed the client and fails loudly (exit 1).
 */
export function classifyIngestStop(error: unknown): IngestStop | null {
  if (error instanceof HttpDailyBudgetExhaustedError) {
    return { kind: 'client-daily-budget', resetsAt: error.resetsAt };
  }
  if (error instanceof OpenStatesRateLimitPersistedError) {
    return { kind: 'server-daily-quota', endpoint: error.endpoint };
  }
  return null;
}

/**
 * 'client-daily-budget; resets at 2026-09-28T00:00:00.000Z' or
 * 'server-daily-quota on GET https://v3.openstates.org/bills?…; resets at 2026-09-28T00:00:00.000Z',
 * for `ingest_runs.error`.
 */
export function describeIngestStop(stop: IngestStop, resetsAt: string): string {
  return stop.kind === 'client-daily-budget'
    ? `client-daily-budget; resets at ${stop.resetsAt}`
    : `server-daily-quota on ${stop.endpoint}; resets at ${resetsAt}`;
}
