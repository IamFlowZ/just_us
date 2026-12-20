/**
 * Pure: an outcome → the HTTP response plan. Every page is `no-store` and `noindex` (the result holds
 * an address; nothing caches it and no search engine sees it). Redirects go to the bare form path and
 * never carry input.
 */
import { assertNever } from '@just-us/shared';
import type { LookupOutcome } from './lookup-outcome.js';
import { LOOKUP_FORM_PATH } from './lookup-paths.js';
import { LOOKUP_SETTINGS } from './lookup-settings.js';
import { type LookupPageView, toLookupPageView } from './lookup-view-model.js';

export type LookupPageStatus = 200 | 405 | 413 | 415 | 422 | 429 | 500 | 502 | 503;

export type LookupResponsePlan =
  | { readonly kind: 'redirect'; readonly status: 303; readonly location: typeof LOOKUP_FORM_PATH }
  | {
      readonly kind: 'page';
      readonly status: LookupPageStatus;
      /** Always Cache-Control: no-store and X-Robots-Tag: noindex. */
      readonly headers: Readonly<Record<string, string>>;
      readonly view: LookupPageView;
    };

export const LOOKUP_RESPONSE_HEADERS = {
  cacheControl: 'Cache-Control',
  robotsTag: 'X-Robots-Tag',
  retryAfter: 'Retry-After',
  allow: 'Allow',
} as const;

const PAGE_HEADERS: Readonly<Record<string, string>> = Object.freeze({
  [LOOKUP_RESPONSE_HEADERS.cacheControl]: 'no-store',
  [LOOKUP_RESPONSE_HEADERS.robotsTag]: 'noindex',
});

const REDIRECT_TO_FORM: LookupResponsePlan = Object.freeze({
  kind: 'redirect',
  status: 303,
  location: LOOKUP_FORM_PATH,
});

function page(
  status: LookupPageStatus,
  view: LookupPageView,
  extraHeaders: Readonly<Record<string, string>> = {},
): LookupResponsePlan {
  return { kind: 'page', status, headers: { ...PAGE_HEADERS, ...extraHeaders }, view };
}

const retryAfter = (seconds: number): Readonly<Record<string, string>> => ({
  [LOOKUP_RESPONSE_HEADERS.retryAfter]: String(seconds),
});

/**
 * Pure, exhaustive over LookupOutcome. `asOf.now` dates the legislator list. Throws only what
 * toLookupPageView throws (an invalid legislator slug), which the handler classifies as `failed`.
 */
export function planLookupResponse(
  outcome: LookupOutcome,
  asOf: { readonly now: number },
): LookupResponsePlan {
  switch (outcome.kind) {
    case 'method-redirect':
    case 'query-rejected':
      return REDIRECT_TO_FORM;
    case 'resolved':
    case 'miss':
      return page(200, toLookupPageView(outcome, asOf));
    case 'invalid-address':
    case 'malformed-form':
      return page(422, toLookupPageView(outcome, asOf));
    case 'method-not-allowed':
      return page(405, toLookupPageView(outcome, asOf), {
        [LOOKUP_RESPONSE_HEADERS.allow]: 'POST',
      });
    case 'body-too-large':
      return page(413, toLookupPageView(outcome, asOf));
    case 'unsupported-content-type':
      return page(415, toLookupPageView(outcome, asOf));
    case 'rate-limited':
      return page(429, toLookupPageView(outcome, asOf), retryAfter(outcome.retryAfterSeconds));
    case 'busy':
      return page(
        503,
        toLookupPageView(outcome, asOf),
        retryAfter(LOOKUP_SETTINGS.busyRetryAfterSeconds),
      );
    case 'census-unavailable':
    case 'client-gone':
      return page(
        503,
        toLookupPageView(outcome, asOf),
        retryAfter(LOOKUP_SETTINGS.censusUnavailableRetryAfterSeconds),
      );
    case 'census-contract-violation':
      return page(502, toLookupPageView(outcome, asOf));
    case 'district-reference':
    case 'failed':
      return page(500, toLookupPageView(outcome, asOf));
    default:
      return assertNever(outcome, 'Unhandled lookup outcome');
  }
}
