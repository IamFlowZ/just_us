import type { RetryPolicy } from './host-policy.js';

/** Retried with backoff: timeouts, too-early, throttling and transient server errors. */
export const RETRYABLE_STATUSES: ReadonlySet<number> = new Set([408, 425, 429, 500, 502, 503, 504]);

/** Absent resources, surfaced as a `not-found` miss rather than an error. */
export const NOT_FOUND_STATUSES: ReadonlySet<number> = new Set([404, 410]);

/** Server pushback: the whole host bucket pauses so concurrent callers back off too. */
export const SERVER_PUSHBACK_STATUSES: ReadonlySet<number> = new Set([429, 503]);

/**
 * "Too many requests": retrying at once is certain to be refused again (M1-12). A subset of
 * {@link SERVER_PUSHBACK_STATUSES}.
 */
export const THROTTLE_STATUSES: ReadonlySet<number> = new Set([429]);

/** How the client treats a response status. */
export const STATUS_CLASSES = [
  'success',
  'not-modified',
  'redirect',
  'not-found',
  'retryable',
  'fatal',
] as const;

/** One of {@link STATUS_CLASSES}. */
export type StatusClass = (typeof STATUS_CLASSES)[number];

const HTTP_STATUS_OK_MIN = 200;
const HTTP_STATUS_OK_MAX = 299;
const HTTP_STATUS_REDIRECT_MIN = 300;
const HTTP_STATUS_REDIRECT_MAX = 399;
const HTTP_STATUS_NOT_MODIFIED = 304;
const MILLISECONDS_PER_SECOND = 1_000;

/** 2xx → success; 304 → not-modified; other 3xx → redirect; 404/410 → not-found; RETRYABLE_STATUSES → retryable; else fatal. */
export function classifyStatus(status: number): StatusClass {
  if (status >= HTTP_STATUS_OK_MIN && status <= HTTP_STATUS_OK_MAX) {
    return 'success';
  }
  if (status === HTTP_STATUS_NOT_MODIFIED) {
    return 'not-modified';
  }
  if (status >= HTTP_STATUS_REDIRECT_MIN && status <= HTTP_STATUS_REDIRECT_MAX) {
    return 'redirect';
  }
  if (NOT_FOUND_STATUSES.has(status)) {
    return 'not-found';
  }
  return RETRYABLE_STATUSES.has(status) ? 'retryable' : 'fatal';
}

const DELTA_SECONDS_PATTERN = /^\d+$/;
/** Every HTTP-date format (IMF-fixdate, RFC 850, asctime) has an hh:mm:ss time of day. */
const HTTP_DATE_TIME_OF_DAY_PATTERN = /\b\d{2}:\d{2}:\d{2}\b/;

/**
 * `Retry-After` in ms: "30" → 30_000; an HTTP-date → max(0, date − now); absent or unparseable → null.
 * Only digit strings count as delta-seconds, and only strings with a time of day are tried as dates,
 * so V8's lenient `Date.parse` cannot turn "1.5" into a year-2001 instant.
 */
export function parseRetryAfterMs(headerValue: string | null, now: number): number | null {
  if (headerValue === null) {
    return null;
  }
  const value = headerValue.trim();
  if (DELTA_SECONDS_PATTERN.test(value)) {
    return Number(value) * MILLISECONDS_PER_SECOND;
  }
  if (!HTTP_DATE_TIME_OF_DAY_PATTERN.test(value)) {
    return null;
  }
  const retryAt = Date.parse(value);
  return Number.isNaN(retryAt) ? null : Math.max(0, retryAt - now);
}

/** Full jitter: floor(random() · min(maxDelayMs, baseDelayMs · 2^(attempt − 1))); attempt is 1-based. */
export function computeBackoffDelayMs(
  attempt: number,
  policy: RetryPolicy,
  random: () => number,
): number {
  if (!Number.isInteger(attempt) || attempt < 1) {
    throw new RangeError(`computeBackoffDelayMs: attempt must be an integer >= 1, got ${attempt}`);
  }
  const ceilingMs = Math.min(policy.maxDelayMs, policy.baseDelayMs * 2 ** (attempt - 1));
  return Math.min(ceilingMs, Math.max(0, Math.floor(random() * ceilingMs)));
}

/**
 * The delay before retrying a retryable status that carried no usable `Retry-After`: full jitter
 * ({@link computeBackoffDelayMs}), raised to `policy.throttleRetryFloorMs` for a
 * {@link THROTTLE_STATUSES} status (M1-12). A `Retry-After` that is present and parses (even `0`)
 * is the server's answer and is used as is; this function is not consulted for it.
 */
export function computeStatusBackoffDelayMs(
  status: number,
  attempt: number,
  policy: RetryPolicy,
  random: () => number,
): number {
  const jitteredMs = computeBackoffDelayMs(attempt, policy, random);
  return THROTTLE_STATUSES.has(status)
    ? Math.max(policy.throttleRetryFloorMs, jitteredMs)
    : jitteredMs;
}

/** How a rejected fetch (or body read) is treated. */
export const FETCH_FAILURE_KINDS = ['network', 'timeout', 'aborted', 'unknown'] as const;

/** One of {@link FETCH_FAILURE_KINDS}. */
export type FetchFailureKind = (typeof FETCH_FAILURE_KINDS)[number];

/**
 * undici's TypeError messages for transport failures: 'fetch failed' wraps DNS, connect, reset and
 * TLS errors before the response; 'terminated' is a socket closed while the body was streaming.
 */
const UNDICI_NETWORK_FAILURE_MESSAGES: ReadonlySet<string> = new Set([
  'fetch failed',
  'terminated',
]);

/**
 * error === timeoutReason → 'timeout' (classified by identity, never by message); callerSignal
 * aborted → 'aborted'; undici's TypeError('fetch failed' | 'terminated') → 'network'; anything else
 * → 'unknown', which the client rethrows as a programmer error.
 */
export function classifyFetchFailure(
  error: unknown,
  timeoutReason: unknown,
  callerSignal: AbortSignal | undefined,
): FetchFailureKind {
  if (error === timeoutReason) {
    return 'timeout';
  }
  if (callerSignal?.aborted === true) {
    return 'aborted';
  }
  if (error instanceof TypeError && UNDICI_NETWORK_FAILURE_MESSAGES.has(error.message)) {
    return 'network';
  }
  return 'unknown';
}
