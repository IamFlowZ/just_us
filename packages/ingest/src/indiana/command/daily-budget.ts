/**
 * The Open States daily request budget across processes (design §3.11, §4.6): what earlier runs
 * spent today (UTC) seeds the HTTP client's per-host budget, and running out, or the server's own
 * 429 through every retry, is a clean stop rather than a failure.
 */
import {
  HttpDailyBudgetExhaustedError,
  HttpRetryExhaustedError,
  KNOWN_HOSTS,
  nextUtcMidnight,
  OPENSTATES_REQUESTS_PER_DAY,
} from '@just-us/shared';

const HTTP_STATUS_TOO_MANY_REQUESTS = 429;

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
  /** The server answered 429 through every retry (it sends no Retry-After). */
  | { readonly kind: 'server-rate-limited'; readonly endpoint: string };

function endpointHost(endpoint: string): string | null {
  const url = endpoint.split(' ').at(-1) ?? '';
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return null;
  }
}

/**
 * A stop for our exhausted daily counter, or for retries exhausted on a 429 from
 * v3.openstates.org; null for every other error, which is then a failure.
 */
export function classifyIngestStop(error: unknown): IngestStop | null {
  if (error instanceof HttpDailyBudgetExhaustedError) {
    return { kind: 'client-daily-budget', resetsAt: error.resetsAt };
  }
  if (error instanceof HttpRetryExhaustedError) {
    const last = error.attempts.at(-1)?.outcome;
    const isRateLimited = last?.kind === 'status' && last.status === HTTP_STATUS_TOO_MANY_REQUESTS;
    if (isRateLimited && endpointHost(error.endpoint) === KNOWN_HOSTS.openStates) {
      return { kind: 'server-rate-limited', endpoint: error.endpoint };
    }
  }
  return null;
}

/** 'OPENSTATES_QUOTA_STOP: client-daily-budget; resets at 2026-09-28T00:00:00.000Z' for `ingest_runs.error`. */
export function describeIngestStop(stop: IngestStop, resetsAt: string): string {
  return stop.kind === 'client-daily-budget'
    ? `client-daily-budget; resets at ${stop.resetsAt}`
    : `server-rate-limited on ${stop.endpoint}; resets at ${resetsAt}`;
}
