/** Steady request rate and how many requests may go out back to back. */
export interface RateLimitPolicy {
  readonly tokensPerSecond: number;
  readonly burst: number;
}

/** Retry schedule for retryable statuses, network errors and timeouts. */
export interface RetryPolicy {
  /** Total attempts including the first. */
  readonly maxAttempts: number;
  /** Full-jitter backoff base. */
  readonly baseDelayMs: number;
  /** Backoff cap. */
  readonly maxDelayMs: number;
  /**
   * The longest one request waits for server pushback. A `Retry-After` up to this is slept and
   * retried. A longer one ends the request and pauses the host (see `maxHostPauseMs`). While a host
   * pause has more than this left, requests to the host fail at once (HttpHostPausedError) instead
   * of being held: a CLI must not hang for an hour.
   */
  readonly maxRetryAfterMs: number;
  /**
   * M1-12. The least a 429 without a usable `Retry-After` waits before its retry, and how long it
   * holds the host. An immediate retry is certain to be throttled again, and it still costs an
   * attempt (and a daily-budget slot on a budgeted host). Full jitter above the floor is kept.
   */
  readonly throttleRetryFloorMs: number;
  /**
   * M1-12. The longest pause a `Retry-After` beyond `maxRetryAfterMs` can put on the host. A longer
   * one is clamped to this, so a misbehaving server cannot shut a host for days. When the pause
   * ends, one probe request goes out, and the server may pause the host again.
   */
  readonly maxHostPauseMs: number;
}

/** Everything the client needs to know about one host. */
export interface HostPolicy {
  readonly rateLimit: RateLimitPolicy;
  /** Requests per UTC day, counted per attempt; null = no budget. */
  readonly dailyBudget: number | null;
  /** Per attempt; covers connect, headers and body. */
  readonly timeoutMs: number;
  readonly retry: RetryPolicy;
  /**
   * false ⇒ endpoints (and redirect locations) in logs, errors and meta are origin + pathname only, and, for
   * transport errors, query values are stripped from the thrown error, its cause chain and stack (M1-15).
   */
  readonly logQueryString: boolean;
  /**
   * false ⇒ error and miss body previews are withheld, and misses carry no body digest (the Census
   * geocoder echoes the address).
   */
  readonly captureBodyPreview: boolean;
}

const MILLISECONDS_PER_SECOND = 1_000;
const SECONDS_PER_MINUTE = 60;
const SECONDS_PER_HOUR = 3_600;

/** The least wait after a 429 without Retry-After (card: "e.g. 1 s"). */
const THROTTLE_RETRY_FLOOR_MS = 1_000;
/** api.data.gov lifts a blocked key "by waiting an hour" (docs/research/congress-gov-api.md). */
const MAX_HOST_PAUSE_MS = SECONDS_PER_HOUR * MILLISECONDS_PER_SECOND;

/** The largest delay `setTimeout` honours; longer delays fire immediately. */
export const MAX_TIMER_DELAY_MS = 2_147_483_647;

/** `requests` per second, at most `burst` back to back. */
export function perSecond(requests: number, burst: number): RateLimitPolicy {
  return Object.freeze({ tokensPerSecond: requests, burst });
}

/** `requests` per minute, at most `burst` back to back. */
export function perMinute(requests: number, burst: number): RateLimitPolicy {
  return Object.freeze({ tokensPerSecond: requests / SECONDS_PER_MINUTE, burst });
}

/** `requests` per hour, at most `burst` back to back. */
export function perHour(requests: number, burst: number): RateLimitPolicy {
  return Object.freeze({ tokensPerSecond: requests / SECONDS_PER_HOUR, burst });
}

/** Hosts with a registered default policy. Buckets are keyed by `url.hostname`. */
export const KNOWN_HOSTS = {
  congressGov: 'api.congress.gov',
  govInfo: 'api.govinfo.gov',
  openStates: 'v3.openstates.org',
  /** Bulk session zips (public-read S3). */
  openStatesData: 'data.openstates.org',
  senateGov: 'www.senate.gov',
  houseClerk: 'clerk.house.gov',
  censusGeocoder: 'geocoding.geo.census.gov',
  /** @unitedstates congress-legislators files (identifier crosswalk, M1-05). */
  unitedStatesGitHubPages: 'unitedstates.github.io',
  /** GitHub REST API: directory listings of openstates/people at a pinned commit (M2-17). Anonymous. */
  gitHubApi: 'api.github.com',
  /** Raw files of a GitHub repository at a pinned commit (M2-17). */
  gitHubRaw: 'raw.githubusercontent.com',
  /** Outgoing mail (M4-02). */
  postmark: 'api.postmarkapp.com',
} as const;

/** One of the {@link KNOWN_HOSTS} hostnames. */
export type KnownHost = (typeof KNOWN_HOSTS)[keyof typeof KNOWN_HOSTS];

/** api.data.gov limit per key for api.congress.gov (rolling hour). */
export const CONGRESS_GOV_REQUESTS_PER_HOUR = 5_000;
/** api.data.gov limit per key for api.govinfo.gov. */
export const GOVINFO_REQUESTS_PER_HOUR = 36_000;
/** Open States default tier, fixed-minute buckets. */
export const OPENSTATES_REQUESTS_PER_MINUTE = 10;
/** Open States default tier, day bucket resetting at 00:00 UTC (undocumented, verified in source). */
export const OPENSTATES_REQUESTS_PER_DAY = 250;
/** GitHub's anonymous REST limit per IP (rolling hour). The term-history backfill makes two calls per run. */
export const GITHUB_ANONYMOUS_REQUESTS_PER_HOUR = 60;
/** For hosts without a published limit (senate.gov, clerk.house.gov, Census, GitHub Pages, S3). */
export const POLITE_REQUESTS_PER_SECOND = 2;

/** Postmark documents no limit. Five a second sends 1,000 digests in under four minutes (M4-02). */
export const POSTMARK_REQUESTS_PER_SECOND = 5;

const API_DATA_GOV_BURST = 10;
/**
 * 1, not 2 (M1-12, adopting M1-13 R1): Open States counts in fixed minutes of its own clock, and a
 * full bucket of 2 at 10/min lets 11 requests into one server minute (0, 0, 6, …, 54 s). At burst 1
 * no window shorter than a minute holds more than 10.
 */
const OPENSTATES_BURST = 1;
const POLITE_BURST = 2;
/** The two directory listings of one term-history run may go out back to back. */
const GITHUB_API_BURST = 2;
const POSTMARK_BURST = 5;
const POSTMARK_TIMEOUT_MS = 15 * MILLISECONDS_PER_SECOND;
const DEFAULT_TIMEOUT_MS = 30 * MILLISECONDS_PER_SECOND;
const OPENSTATES_TIMEOUT_MS = 60 * MILLISECONDS_PER_SECOND; // per_page 20 → multi-MB pages
const LARGE_FILE_TIMEOUT_MS = 60 * MILLISECONDS_PER_SECOND; // legislators-current.json is 1.4 MB
const BULK_DOWNLOAD_TIMEOUT_MS = 300 * MILLISECONDS_PER_SECOND;
const CENSUS_GEOCODER_TIMEOUT_MS = 10 * MILLISECONDS_PER_SECOND;
const CENSUS_GEOCODER_MAX_ATTEMPTS = 2;

/** 4 attempts; full jitter from 1 s capped at 30 s; Retry-After honoured up to 120 s; 429 floor 1 s; host pause ≤ 1 h. */
export const DEFAULT_RETRY_POLICY: RetryPolicy = Object.freeze({
  maxAttempts: 4,
  baseDelayMs: 1_000,
  maxDelayMs: 30_000,
  maxRetryAfterMs: 120_000,
  throttleRetryFloorMs: THROTTLE_RETRY_FLOOR_MS,
  maxHostPauseMs: MAX_HOST_PAUSE_MS,
});

/** Applied to hosts nobody registered: conservative, and logged once per host at warn. */
export const DEFAULT_HOST_POLICY: HostPolicy = Object.freeze({
  rateLimit: perSecond(1, 1),
  dailyBudget: null,
  timeoutMs: DEFAULT_TIMEOUT_MS,
  retry: DEFAULT_RETRY_POLICY,
  logQueryString: false,
  captureBodyPreview: false,
});

const POLITE_RATE_LIMIT = perSecond(POLITE_REQUESTS_PER_SECOND, POLITE_BURST);

/** Per-host defaults (see docs/design/M1-03-http-client.md §3.6 and §7). */
export const DEFAULT_HOST_POLICIES: Readonly<Record<KnownHost, HostPolicy>> = Object.freeze({
  [KNOWN_HOSTS.congressGov]: Object.freeze({
    ...DEFAULT_HOST_POLICY,
    rateLimit: perHour(CONGRESS_GOV_REQUESTS_PER_HOUR, API_DATA_GOV_BURST),
    logQueryString: true,
    captureBodyPreview: true,
  }),
  [KNOWN_HOSTS.govInfo]: Object.freeze({
    ...DEFAULT_HOST_POLICY,
    rateLimit: perHour(GOVINFO_REQUESTS_PER_HOUR, API_DATA_GOV_BURST),
    logQueryString: true,
    captureBodyPreview: true,
  }),
  [KNOWN_HOSTS.openStates]: Object.freeze({
    ...DEFAULT_HOST_POLICY,
    rateLimit: perMinute(OPENSTATES_REQUESTS_PER_MINUTE, OPENSTATES_BURST),
    dailyBudget: OPENSTATES_REQUESTS_PER_DAY,
    timeoutMs: OPENSTATES_TIMEOUT_MS,
    logQueryString: true,
    captureBodyPreview: true,
  }),
  [KNOWN_HOSTS.openStatesData]: Object.freeze({
    ...DEFAULT_HOST_POLICY,
    rateLimit: POLITE_RATE_LIMIT,
    timeoutMs: BULK_DOWNLOAD_TIMEOUT_MS,
    captureBodyPreview: true,
  }),
  [KNOWN_HOSTS.senateGov]: Object.freeze({
    ...DEFAULT_HOST_POLICY,
    rateLimit: POLITE_RATE_LIMIT,
    logQueryString: true,
    captureBodyPreview: true,
  }),
  [KNOWN_HOSTS.houseClerk]: Object.freeze({
    ...DEFAULT_HOST_POLICY,
    rateLimit: POLITE_RATE_LIMIT,
    logQueryString: true,
    captureBodyPreview: true,
  }),
  // The query string is the resident's address, and response bodies echo it: never log either.
  [KNOWN_HOSTS.censusGeocoder]: Object.freeze({
    ...DEFAULT_HOST_POLICY,
    rateLimit: POLITE_RATE_LIMIT,
    timeoutMs: CENSUS_GEOCODER_TIMEOUT_MS,
    retry: Object.freeze({ ...DEFAULT_RETRY_POLICY, maxAttempts: CENSUS_GEOCODER_MAX_ATTEMPTS }),
    logQueryString: false,
    captureBodyPreview: false,
  }),
  [KNOWN_HOSTS.unitedStatesGitHubPages]: Object.freeze({
    ...DEFAULT_HOST_POLICY,
    rateLimit: POLITE_RATE_LIMIT,
    timeoutMs: LARGE_FILE_TIMEOUT_MS,
    logQueryString: true,
    captureBodyPreview: true,
  }),
  // `?ref=<sha>` and the responses are public repository data.
  [KNOWN_HOSTS.gitHubApi]: Object.freeze({
    ...DEFAULT_HOST_POLICY,
    rateLimit: perHour(GITHUB_ANONYMOUS_REQUESTS_PER_HOUR, GITHUB_API_BURST),
    logQueryString: true,
    captureBodyPreview: true,
  }),
  // About 187 person files per backfill at 2/s: roughly 95 s.
  [KNOWN_HOSTS.gitHubRaw]: Object.freeze({
    ...DEFAULT_HOST_POLICY,
    rateLimit: POLITE_RATE_LIMIT,
    logQueryString: true,
    captureBodyPreview: true,
  }),
  // Requests and refusals carry subscribers' e-mail addresses: never log a query or a body (M4-02).
  [KNOWN_HOSTS.postmark]: Object.freeze({
    ...DEFAULT_HOST_POLICY,
    rateLimit: perSecond(POSTMARK_REQUESTS_PER_SECOND, POSTMARK_BURST),
    timeoutMs: POSTMARK_TIMEOUT_MS,
    logQueryString: false,
    captureBodyPreview: false,
  }),
});

const KNOWN_HOST_NAMES: ReadonlySet<string> = new Set(Object.values(KNOWN_HOSTS));

/** True for a hostname in {@link KNOWN_HOSTS} (compare lower-cased, as `URL` produces). */
export function isKnownHost(hostname: string): hostname is KnownHost {
  return KNOWN_HOST_NAMES.has(hostname);
}

function findHostOverride(
  overrides: Readonly<Record<string, Partial<HostPolicy>>>,
  hostname: string,
): Partial<HostPolicy> | undefined {
  const exact = overrides[hostname];
  if (exact !== undefined) {
    return exact;
  }
  return Object.entries(overrides).find(([host]) => host.toLowerCase() === hostname)?.[1];
}

/**
 * DEFAULT_HOST_POLICY ← DEFAULT_HOST_POLICIES[host] ← overrides[host], shallow per key (a supplied
 * `retry` or `rateLimit` replaces the whole object). A host that is neither known nor overridden
 * gets `unknownHostPolicy`. Override keys match case-insensitively.
 */
export function resolveHostPolicy(
  hostname: string,
  overrides: Readonly<Record<string, Partial<HostPolicy>>>,
  unknownHostPolicy: HostPolicy = DEFAULT_HOST_POLICY,
): HostPolicy {
  const host = hostname.toLowerCase();
  const override = findHostOverride(overrides, host);
  const knownPolicy = isKnownHost(host) ? DEFAULT_HOST_POLICIES[host] : undefined;
  if (override === undefined) {
    return knownPolicy ?? unknownHostPolicy;
  }
  return Object.freeze({ ...(knownPolicy ?? DEFAULT_HOST_POLICY), ...override });
}

/** True when `hostname` has a default policy or an entry in `overrides` (no unknown-host warning). */
export function isRegisteredHost(
  hostname: string,
  overrides: Readonly<Record<string, Partial<HostPolicy>>>,
): boolean {
  const host = hostname.toLowerCase();
  return isKnownHost(host) || findHostOverride(overrides, host) !== undefined;
}

function describePolicyProblems(policy: HostPolicy): readonly string[] {
  const { rateLimit, retry } = policy;
  const isDelay = (value: number): boolean =>
    Number.isFinite(value) && value >= 0 && value <= MAX_TIMER_DELAY_MS;
  const checks: readonly (readonly [boolean, string])[] = [
    [
      Number.isFinite(rateLimit.tokensPerSecond) && rateLimit.tokensPerSecond > 0,
      'rateLimit.tokensPerSecond must be > 0',
    ],
    [Number.isFinite(rateLimit.burst) && rateLimit.burst >= 1, 'rateLimit.burst must be >= 1'],
    [
      policy.dailyBudget === null ||
        (Number.isInteger(policy.dailyBudget) && policy.dailyBudget >= 0),
      'dailyBudget must be null or an integer >= 0',
    ],
    [
      isDelay(policy.timeoutMs) && policy.timeoutMs > 0,
      `timeoutMs must be in 1..${MAX_TIMER_DELAY_MS}`,
    ],
    [
      Number.isInteger(retry.maxAttempts) && retry.maxAttempts >= 1,
      'retry.maxAttempts must be an integer >= 1',
    ],
    [isDelay(retry.baseDelayMs), `retry.baseDelayMs must be in 0..${MAX_TIMER_DELAY_MS}`],
    [isDelay(retry.maxDelayMs), `retry.maxDelayMs must be in 0..${MAX_TIMER_DELAY_MS}`],
    [isDelay(retry.maxRetryAfterMs), `retry.maxRetryAfterMs must be in 0..${MAX_TIMER_DELAY_MS}`],
    [
      isDelay(retry.throttleRetryFloorMs) && retry.throttleRetryFloorMs <= retry.maxRetryAfterMs,
      'retry.throttleRetryFloorMs must be in 0..retry.maxRetryAfterMs',
    ],
    [
      isDelay(retry.maxHostPauseMs) && retry.maxHostPauseMs >= retry.maxRetryAfterMs,
      `retry.maxHostPauseMs must be in retry.maxRetryAfterMs..${MAX_TIMER_DELAY_MS}`,
    ],
  ];
  return checks.filter(([valid]) => !valid).map(([, problem]) => problem);
}

/** Throws a RangeError naming every invalid field; a bad policy is a programmer error. */
export function assertValidHostPolicy(host: string, policy: HostPolicy): void {
  const problems = describePolicyProblems(policy);
  if (problems.length > 0) {
    throw new RangeError(`Invalid HTTP host policy for ${host}: ${problems.join('; ')}`);
  }
}
