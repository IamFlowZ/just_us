/**
 * What a page view is counted under (M2-25 §3.2): the closed vocabularies Caddy's `map` writes, and the
 * pure rule from one access-log entry to a `page_views_daily` key. PAGE_TYPES and METHOD_CLASSES must
 * match deploy/caddy/Caddyfile; tools/deploy/caddyfile-page-map.test.ts checks that they do.
 */
import type { AccessLogEntry } from './access-log-line.js';
import { type OwnHosts, toStoredReferrerHost } from './referrer-host.js';

/** The page types Caddy classifies requests into; `other` is everything it does not recognise. */
export const PAGE_TYPES = [
  'home',
  'legislators_index',
  'legislator',
  'bill',
  'vote',
  'lookup',
  'lookup_results',
  'subscribe',
  'subscribe_confirm',
  'unsubscribe',
  'methodology',
  'policy',
  'asset',
  'robots',
  'sitemap',
  'other',
] as const;
/** One of {@link PAGE_TYPES}. */
export type PageType = (typeof PAGE_TYPES)[number];

/** Method classes: the method itself is visitor text, so anything unusual is `OTHER`. */
export const METHOD_CLASSES = ['GET', 'HEAD', 'POST', 'OTHER'] as const;
/** One of {@link METHOD_CLASSES}. */
export type MethodClass = (typeof METHOD_CLASSES)[number];

/** Status classes stored; 304 counts as `2xx` (see {@link toPageViewKey}). */
export const STATUS_CLASSES = ['2xx', '3xx', '4xx', '5xx'] as const;
/** One of {@link STATUS_CLASSES}. */
export type StatusClass = (typeof STATUS_CLASSES)[number];

/** What `page_views_daily` is keyed on. */
export interface PageViewKey {
  /** YYYY-MM-DD, UTC. */
  readonly day: string;
  readonly pageType: PageType;
  readonly pagePath: string;
  readonly statusClass: StatusClass;
  readonly referrerHost: string;
}

const LOWEST_FINAL_STATUS = 200;
const NOT_MODIFIED = 304;
const ISO_DATE_LENGTH = 'YYYY-MM-DD'.length;

/** Pure: the UTC calendar day of an instant. */
export function toUtcDay(instant: Date): string {
  return instant.toISOString().slice(0, ISO_DATE_LENGTH);
}

function toStatusClass(status: number): StatusClass {
  // Pages are sent `no-cache`, so a returning visitor's browser revalidates and gets a 304: that person
  // saw the page. Under 3xx it would be mixed with redirects and repeat views would disappear.
  if (status < 300 || status === NOT_MODIFIED) {
    return '2xx';
  }
  if (status < 400) {
    return '3xx';
  }
  return status < 500 ? '4xx' : '5xx';
}

/**
 * Pure. Null: the request is not counted (HEAD, or the client left before any response). Referrers from
 * `ownHosts` (this site) are stored as none.
 */
export function toPageViewKey(entry: AccessLogEntry, ownHosts: OwnHosts): PageViewKey | null {
  if (entry.method === 'HEAD' || entry.status < LOWEST_FINAL_STATUS) {
    return null;
  }
  const day = toUtcDay(entry.at);
  const statusClass = toStatusClass(entry.status);
  const referrerHost = toStoredReferrerHost(entry.referrerHost, ownHosts);
  if (statusClass === '4xx') {
    return { day, pageType: 'other', pagePath: '', statusClass, referrerHost: '' };
  }
  if (entry.pageType === 'asset') {
    return { day, pageType: 'asset', pagePath: '', statusClass, referrerHost: '' };
  }
  if (entry.pageType === 'lookup_results' && entry.method !== 'POST') {
    return { day, pageType: 'other', pagePath: '', statusClass, referrerHost };
  }
  return {
    day,
    pageType: entry.pageType,
    pagePath: statusClass === '5xx' ? '' : entry.pagePath,
    statusClass,
    referrerHost,
  };
}
