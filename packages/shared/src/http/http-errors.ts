import { assertNever } from '../assert-never.js';
import { JustUsError, SHARED_ERROR_CODES } from '../errors/just-us-error.js';
import {
  formatSchemaIssues,
  type SchemaIssueSource,
  type SchemaIssueSummary,
  summarizeSchemaIssues,
} from '../errors/schema-issues.js';
import type { CapturedHeaders, HttpMiss } from './http-types.js';

/** What one attempt ended with. Plain data, safe to log. */
export type HttpAttemptOutcome =
  | { readonly kind: 'status'; readonly status: number; readonly retryAfterMs: number | null }
  | {
      readonly kind: 'network';
      readonly errorName: string;
      readonly errorCode: string | null;
      readonly message: string;
    }
  | { readonly kind: 'timeout'; readonly timeoutMs: number };

/** One attempt in a retry history. */
export interface HttpAttempt {
  /** 1-based. */
  readonly attempt: number;
  /** ISO-8601 from the injected clock. */
  readonly startedAt: string;
  readonly durationMs: number;
  readonly outcome: HttpAttemptOutcome;
  /** The sleep that followed; null on the final attempt. */
  readonly delayBeforeNextMs: number | null;
}

/** Why retrying stopped. */
export const RETRY_EXHAUSTION_REASONS = ['max-attempts', 'retry-after-exceeds-cap'] as const;

/** One of {@link RETRY_EXHAUSTION_REASONS}. */
export type RetryExhaustionReason = (typeof RETRY_EXHAUSTION_REASONS)[number];

function pluralize(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? '' : 's'}`;
}

function describeAttemptOutcome(outcome: HttpAttemptOutcome): string {
  switch (outcome.kind) {
    case 'status':
      return outcome.retryAfterMs === null
        ? `HTTP ${outcome.status}`
        : `HTTP ${outcome.status}, Retry-After ${outcome.retryAfterMs} ms`;
    case 'network':
      return `network error${outcome.errorCode === null ? '' : ` ${outcome.errorCode}`} (${outcome.message})`;
    case 'timeout':
      return `timed out after ${outcome.timeoutMs} ms`;
    default:
      return assertNever(outcome, 'Unknown HTTP attempt outcome');
  }
}

/** The exact error for "retries exhausted": every attempt, in order, with what happened and how long we slept. */
export class HttpRetryExhaustedError extends JustUsError<
  typeof SHARED_ERROR_CODES.HTTP_RETRY_EXHAUSTED
> {
  readonly endpoint: string;
  readonly reason: RetryExhaustionReason;
  readonly attempts: readonly HttpAttempt[];
  /**
   * M1-12. ISO end of the host pause set by the outcome that gave up ('retry-after-exceeds-cap' on
   * a 429/503), so the caller can say when to run again; null otherwise.
   */
  readonly hostPausedUntil: string | null;

  constructor(input: {
    readonly endpoint: string;
    readonly reason: RetryExhaustionReason;
    readonly attempts: readonly HttpAttempt[];
    /** Default null. */
    readonly hostPausedUntil?: string | null | undefined;
    readonly cause?: unknown;
  }) {
    const attempts = Object.freeze([...input.attempts]);
    const hostPausedUntil = input.hostPausedUntil ?? null;
    const lastAttempt = attempts.at(-1);
    const last = lastAttempt === undefined ? 'none' : describeAttemptOutcome(lastAttempt.outcome);
    const paused = hostPausedUntil === null ? '' : `; host paused until ${hostPausedUntil}`;
    super({
      code: SHARED_ERROR_CODES.HTTP_RETRY_EXHAUSTED,
      message: `${input.endpoint} failed after ${pluralize(attempts.length, 'attempt')} (${input.reason}); last: ${last}${paused}`,
      cause: input.cause,
      context: { endpoint: input.endpoint, reason: input.reason, attempts, hostPausedUntil },
    });
    this.endpoint = input.endpoint;
    this.reason = input.reason;
    this.attempts = attempts;
    this.hostPausedUntil = hostPausedUntil;
  }
}

/**
 * M1-12. The request was not sent: a server pause on its host ends more than
 * `retry.maxRetryAfterMs` from now. Thrown before the attempt's daily-budget slot is taken and
 * before anything is sent. Also thrown to a caller queued in the rate limiter when such a pause
 * releases it; that caller's slot was already counted. Run again after `pausedUntil`.
 */
export class HttpHostPausedError extends JustUsError<typeof SHARED_ERROR_CODES.HTTP_HOST_PAUSED> {
  readonly host: string;
  readonly endpoint: string;
  /** ISO-8601 instant the pause ends. */
  readonly pausedUntil: string;
  /** Attempts this request made before it met the pause (it was retrying); [] if nothing went out. */
  readonly attempts: readonly HttpAttempt[];

  constructor(input: {
    readonly host: string;
    readonly endpoint: string;
    readonly pausedUntil: string;
    readonly attempts: readonly HttpAttempt[];
  }) {
    const attempts = Object.freeze([...input.attempts]);
    super({
      code: SHARED_ERROR_CODES.HTTP_HOST_PAUSED,
      message: `${input.endpoint} was not sent: ${input.host} is paused by server pushback until ${input.pausedUntil}`,
      context: {
        host: input.host,
        endpoint: input.endpoint,
        pausedUntil: input.pausedUntil,
        attempts,
      },
    });
    this.host = input.host;
    this.endpoint = input.endpoint;
    this.pausedUntil = input.pausedUntil;
    this.attempts = attempts;
  }
}

/** Non-retryable status (400, 401, 403, 405…, 422, 451, 501, …). Thrown without retrying. */
export class HttpStatusError extends JustUsError<typeof SHARED_ERROR_CODES.HTTP_STATUS> {
  readonly endpoint: string;
  readonly status: number;
  readonly headers: CapturedHeaders;
  /** ≤ 200 chars, whitespace-collapsed, address-scrubbed; withheld when the host policy says so. */
  readonly bodyPreview: string;

  constructor(input: {
    readonly endpoint: string;
    readonly status: number;
    readonly headers: CapturedHeaders;
    readonly bodyPreview: string;
  }) {
    const detail = input.bodyPreview === '' ? '' : `: ${input.bodyPreview}`;
    super({
      code: SHARED_ERROR_CODES.HTTP_STATUS,
      message: `${input.endpoint} returned HTTP ${input.status}${detail}`,
      context: {
        endpoint: input.endpoint,
        status: input.status,
        headers: input.headers,
        bodyPreview: input.bodyPreview,
      },
    });
    this.endpoint = input.endpoint;
    this.status = input.status;
    this.headers = input.headers;
    this.bodyPreview = input.bodyPreview;
  }
}

/** The caller's AbortSignal fired during a request, a rate-limit wait, or a backoff sleep. */
export class HttpAbortedError extends JustUsError<typeof SHARED_ERROR_CODES.HTTP_ABORTED> {
  readonly endpoint: string;

  constructor(input: { readonly endpoint: string; readonly cause?: unknown }) {
    super({
      code: SHARED_ERROR_CODES.HTTP_ABORTED,
      message: `${input.endpoint} was aborted by the caller`,
      cause: input.cause,
      context: { endpoint: input.endpoint },
    });
    this.endpoint = input.endpoint;
  }
}

/** The host's daily request budget is used up. Thrown before any network call. */
export class HttpDailyBudgetExhaustedError extends JustUsError<
  typeof SHARED_ERROR_CODES.HTTP_DAILY_BUDGET_EXHAUSTED
> {
  readonly host: string;
  readonly limit: number;
  readonly used: number;
  /** ISO-8601 instant of the next 00:00 UTC. */
  readonly resetsAt: string;

  constructor(input: {
    readonly host: string;
    readonly limit: number;
    readonly used: number;
    readonly resetsAt: string;
  }) {
    super({
      code: SHARED_ERROR_CODES.HTTP_DAILY_BUDGET_EXHAUSTED,
      message: `Daily request budget for ${input.host} is used up (${input.used} of ${input.limit}); resets at ${input.resetsAt}`,
      context: { ...input },
    });
    this.host = input.host;
    this.limit = input.limit;
    this.used = input.used;
    this.resetsAt = input.resetsAt;
  }
}

/** A 2xx JSON/XML body that fails the caller's zod schema: the data contract is broken. */
export class HttpSchemaMismatchError extends JustUsError<
  typeof SHARED_ERROR_CODES.HTTP_SCHEMA_MISMATCH
> {
  readonly endpoint: string;
  readonly issueCount: number;
  /** The first five issues, without input values. */
  readonly issues: readonly SchemaIssueSummary[];

  constructor(input: { readonly endpoint: string; readonly schemaError: SchemaIssueSource }) {
    const issues = summarizeSchemaIssues(input.schemaError);
    const issueCount = input.schemaError.issues.length;
    const elided = issueCount > issues.length ? '; …' : '';
    super({
      code: SHARED_ERROR_CODES.HTTP_SCHEMA_MISMATCH,
      message: `Response from ${input.endpoint} did not match schema (${pluralize(issueCount, 'issue')}): ${formatSchemaIssues(issues)}${elided}`,
      context: { endpoint: input.endpoint, issueCount, issues },
    });
    this.endpoint = input.endpoint;
    this.issueCount = issueCount;
    this.issues = issues;
  }
}

function describeMiss(miss: HttpMiss): string {
  const { endpoint, status } = miss.meta;
  switch (miss.kind) {
    case 'not-modified':
      return `${endpoint} was not modified (HTTP ${status}) where a body was required`;
    case 'not-found':
      return miss.reason === 'redirect'
        ? `${endpoint} redirected (HTTP ${status}) to ${miss.location ?? 'no location'}; treated as not found`
        : `${endpoint} was not found (HTTP ${status})`;
    case 'unexpected-content':
      return `${endpoint} returned ${miss.contentType ?? 'no content type'} where ${miss.expected} was expected: ${miss.bodyPreview}`;
    default:
      return assertNever(miss, 'Unknown HTTP miss');
  }
}

/** Thrown by `requireHttpSuccess` (or a caller) when a miss is a bug at that call site. Carries the miss. */
export class HttpMissError extends JustUsError<typeof SHARED_ERROR_CODES.HTTP_UNEXPECTED_MISS> {
  readonly endpoint: string;
  readonly miss: HttpMiss;

  constructor(miss: HttpMiss) {
    super({
      code: SHARED_ERROR_CODES.HTTP_UNEXPECTED_MISS,
      message: describeMiss(miss),
      context: { endpoint: miss.meta.endpoint, miss },
    });
    this.endpoint = miss.meta.endpoint;
    this.miss = miss;
  }
}

/** `replayFetch` has no recorded exchange for this method + URL. */
export class HttpFixtureMissingError extends JustUsError<
  typeof SHARED_ERROR_CODES.HTTP_FIXTURE_MISSING
> {
  readonly method: string;
  readonly url: string;
  readonly file: string;

  constructor(input: { readonly method: string; readonly url: string; readonly file: string }) {
    super({
      code: SHARED_ERROR_CODES.HTTP_FIXTURE_MISSING,
      message: `No recorded fixture for ${input.method} ${input.url}; expected ${input.file}`,
      context: { ...input },
    });
    this.method = input.method;
    this.url = input.url;
    this.file = input.file;
  }
}

/** A fixture file exists but is not a valid recorded exchange for the request (or a trim broke it). */
export class HttpFixtureInvalidError extends JustUsError<
  typeof SHARED_ERROR_CODES.HTTP_FIXTURE_INVALID
> {
  readonly file: string;

  constructor(input: {
    readonly file: string;
    readonly problem: string;
    readonly cause?: unknown;
  }) {
    super({
      code: SHARED_ERROR_CODES.HTTP_FIXTURE_INVALID,
      message: `Invalid fixture ${input.file}: ${input.problem}`,
      cause: input.cause,
      context: { file: input.file, problem: input.problem },
    });
    this.file = input.file;
  }
}
