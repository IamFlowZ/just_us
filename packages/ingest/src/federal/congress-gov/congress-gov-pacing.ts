/**
 * How this process paces api.congress.gov (M1-13 U2): the default M1-03 policy (5,000/h), or
 * `--rate <n>` from the command line, and what the key's own `x-ratelimit-limit` says about it. Pure.
 */
import {
  CONGRESS_GOV_REQUESTS_PER_HOUR,
  DEFAULT_HOST_POLICIES,
  type HostPolicy,
  KNOWN_HOSTS,
  perHour,
} from '@just-us/shared';

/** Where a run's api.congress.gov pacing came from. */
export const CONGRESS_GOV_PACING_SOURCES = ['default', 'flag'] as const;
/** One of {@link CONGRESS_GOV_PACING_SOURCES}. */
export type CongressGovPacingSource = (typeof CONGRESS_GOV_PACING_SOURCES)[number];

/** How this process paces api.congress.gov: what its HttpClient was built with. */
export interface CongressGovPacing {
  readonly requestsPerHour: number;
  readonly source: CongressGovPacingSource;
}

/**
 * `--rate` (source 'flag') or CONGRESS_GOV_REQUESTS_PER_HOUR (source 'default').
 * @throws RangeError for a non-positive or unsafe integer.
 */
export function congressGovPacing(requestsPerHour: number | undefined): CongressGovPacing {
  if (requestsPerHour === undefined) {
    return Object.freeze({ requestsPerHour: CONGRESS_GOV_REQUESTS_PER_HOUR, source: 'default' });
  }
  if (!Number.isSafeInteger(requestsPerHour) || requestsPerHour < 1) {
    throw new RangeError(
      `congressGovPacing: requestsPerHour must be a positive safe integer, got ${requestsPerHour}`,
    );
  }
  return Object.freeze({ requestsPerHour, source: 'flag' });
}

/**
 * HttpClient `hosts` overrides: for source 'flag', api.congress.gov at perHour(requestsPerHour,
 * burst) with the burst of DEFAULT_HOST_POLICIES[api.congress.gov] (10); `{}` for the default, so
 * M1-03's policy applies untouched. Every other host keeps its policy.
 */
export function congressGovHostOverrides(
  pacing: CongressGovPacing,
): Readonly<Record<string, Partial<HostPolicy>>> {
  if (pacing.source === 'default') {
    return Object.freeze({});
  }
  const burst = DEFAULT_HOST_POLICIES[KNOWN_HOSTS.congressGov].rateLimit.burst;
  return Object.freeze({
    [KNOWN_HOSTS.congressGov]: Object.freeze({
      rateLimit: perHour(pacing.requestsPerHour, burst),
    }),
  });
}

/** What the run's first x-ratelimit-limit says about the pacing. */
export type CongressGovPacingVerdict =
  | { readonly kind: 'within-key-limit' }
  /** Default pacing below the key's limit: an info line names --rate. Never for source 'flag'. */
  | { readonly kind: 'key-allows-more'; readonly keyLimitPerHour: number }
  /** Pacing above the key's limit: RateAboveKeyLimitError for 'flag', a warning for 'default'. */
  | { readonly kind: 'above-key-limit'; readonly keyLimitPerHour: number }
  /** No parsable header (fixtures recorded without it, a proxy that strips it). */
  | { readonly kind: 'key-limit-unknown' };

/**
 * limit null → key-limit-unknown; requestsPerHour > limit → above-key-limit; default and limit >
 * requestsPerHour → key-allows-more; else within-key-limit.
 */
export function judgeCongressGovPacing(
  pacing: CongressGovPacing,
  keyLimitPerHour: number | null,
): CongressGovPacingVerdict {
  if (keyLimitPerHour === null) {
    return { kind: 'key-limit-unknown' };
  }
  if (pacing.requestsPerHour > keyLimitPerHour) {
    return { kind: 'above-key-limit', keyLimitPerHour };
  }
  if (pacing.source === 'default' && keyLimitPerHour > pacing.requestsPerHour) {
    return { kind: 'key-allows-more', keyLimitPerHour };
  }
  return { kind: 'within-key-limit' };
}
