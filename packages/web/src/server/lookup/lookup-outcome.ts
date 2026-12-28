/**
 * Every way a lookup request can end, as data. The handler produces one; the response plan, the view
 * model and the log line are pure functions of it.
 */
import {
  type AddressLookup,
  GEO_ERROR_CODES,
  type InvalidAddressReason,
  type ResolutionMiss,
  type ZipCheck,
} from '@just-us/geo';
import { HttpStatusError, isJustUsError, SHARED_ERROR_CODES } from '@just-us/shared';
import type { DataFreshness } from '../data-freshness.js';

export const LOOKUP_OUTCOME_KINDS = [
  'resolved',
  // ResolutionMiss kinds (geo):
  'no-match',
  'ambiguous',
  'outside-indiana',
  'layer-missing',
  'placeholder-district',
  // our own:
  'invalid-address',
  'malformed-form',
  'body-too-large',
  'unsupported-content-type',
  'method-redirect',
  'method-not-allowed',
  'query-rejected',
  'rate-limited',
  'busy',
  'census-unavailable',
  'census-contract-violation',
  'district-reference',
  'failed',
  'client-gone',
] as const;

export type LookupOutcomeKind = (typeof LOOKUP_OUTCOME_KINDS)[number];

/** The kinds a thrown value is classified into. */
export type LookupFailureKind =
  | 'census-unavailable'
  | 'census-contract-violation'
  | 'district-reference'
  | 'failed'
  | 'client-gone';

/** The early exits answered with a 303 to the form. */
export type LookupRedirectOutcomeKind = 'method-redirect' | 'query-rejected';

/** The early exits that render a page and carry nothing. */
export type LookupBareOutcomeKind =
  | 'malformed-form'
  | 'body-too-large'
  | 'unsupported-content-type'
  | 'method-not-allowed'
  | 'busy';

/** What the digest form after a result needs (M4-01 §4.1): the four districts, signed. */
export interface SubscriptionOffer {
  readonly selectionValue: string;
}

export type LookupOutcome =
  | {
      readonly kind: 'resolved';
      /** Holds the MatchedAddress Secret. */
      readonly lookup: AddressLookup;
      readonly zipCheck: ZipCheck;
      readonly freshness: DataFreshness;
      /** Null: mail is off, or signing failed. */
      readonly subscriptionOffer: SubscriptionOffer | null;
    }
  | { readonly kind: 'miss'; readonly miss: ResolutionMiss }
  | { readonly kind: 'invalid-address'; readonly reason: InvalidAddressReason }
  | { readonly kind: 'rate-limited'; readonly retryAfterSeconds: number }
  | { readonly kind: LookupRedirectOutcomeKind }
  | { readonly kind: LookupBareOutcomeKind }
  | { readonly kind: LookupFailureKind; readonly error: unknown };

/** The outcomes that render a page (the other two are 303 redirects to the form). */
export type LookupPageOutcome = Exclude<
  LookupOutcome,
  { readonly kind: LookupRedirectOutcomeKind }
>;

/** The vocabulary word for an outcome: a miss reports its own kind. */
export function lookupOutcomeKindOf(outcome: LookupOutcome): LookupOutcomeKind {
  return outcome.kind === 'miss' ? outcome.miss.kind : outcome.kind;
}

/** Errors the HTTP client throws when the Census cannot be reached or keeps failing. */
const CENSUS_UNAVAILABLE_CODES: ReadonlySet<string> = new Set([
  SHARED_ERROR_CODES.HTTP_RETRY_EXHAUSTED,
  SHARED_ERROR_CODES.HTTP_HOST_PAUSED,
  SHARED_ERROR_CODES.HTTP_UNEXPECTED_MISS,
]);

/** Errors that mean the Census answered in a shape we no longer understand. */
const CENSUS_CONTRACT_CODES: ReadonlySet<string> = new Set([
  GEO_ERROR_CODES.GEO_CENSUS_CONTRACT_VIOLATION,
  SHARED_ERROR_CODES.HTTP_SCHEMA_MISMATCH,
]);

const FIRST_SERVER_ERROR_STATUS = 500;

/** An abort that escaped unwrapped: the signal's own reason (AbortError, or TimeoutError from the deadline). */
function isAbortReason(error: unknown): boolean {
  return error instanceof Error && (error.name === 'AbortError' || error.name === 'TimeoutError');
}

/**
 * Pure. A thrown value → the failure kind (design §5). An abort is the client leaving when the
 * request's own signal fired (`clientGone`), and otherwise the deadline: the Census was too slow.
 */
export function classifyLookupFailure(error: unknown, clientGone: boolean): LookupFailureKind {
  const code = isJustUsError(error) ? error.code : undefined;
  if (code === SHARED_ERROR_CODES.HTTP_ABORTED || isAbortReason(error)) {
    return clientGone ? 'client-gone' : 'census-unavailable';
  }
  if (code === undefined) {
    return 'failed';
  }
  if (CENSUS_UNAVAILABLE_CODES.has(code)) {
    return 'census-unavailable';
  }
  if (error instanceof HttpStatusError) {
    return error.status >= FIRST_SERVER_ERROR_STATUS ? 'census-unavailable' : 'failed';
  }
  if (CENSUS_CONTRACT_CODES.has(code)) {
    return 'census-contract-violation';
  }
  if (code === GEO_ERROR_CODES.GEO_DISTRICT_REFERENCE) {
    return 'district-reference';
  }
  return 'failed';
}
