/**
 * The site paths each sitemap group lists (M2-15 §3.4): computed from the build's one snapshot with
 * the same path functions the routes use, so the sitemap and the built pages agree by construction.
 * `check-sitemap` (web-check) proves it against dist in both directions. Pure.
 */
import { LOOKUP_FORM_PATH } from '../lookup/lookup-paths.js';
import type { SitePages } from '../read-models/read-site-pages.js';
import {
  billPath,
  CONTRIBUTOR_LICENSE_AGREEMENT_PATH,
  LEGISLATOR_INDEX_PATH,
  legislatorPath,
  METHODOLOGY_PATH,
  TRADEMARK_POLICY_PATH,
  votePath,
} from '../site-routes.js';
import type { SitemapGroup } from './sitemap-groups.js';

/** The home page's path. */
export const HOME_PATH = '/' as const;

/**
 * The static pages, in this order: home, the lookup form, the legislators index, the methodology
 * page, and its two policy documents (the contributor license agreement, the trademark policy).
 */
export const STATIC_SITEMAP_PATHS: readonly `/${string}`[] = [
  HOME_PATH,
  LOOKUP_FORM_PATH,
  LEGISLATOR_INDEX_PATH,
  METHODOLOGY_PATH,
  CONTRIBUTOR_LICENSE_AGREEMENT_PATH,
  TRADEMARK_POLICY_PATH,
];

function compareCodeUnits(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function sortedPaths(paths: readonly `/${string}`[]): readonly `/${string}`[] {
  return paths.toSorted(compareCodeUnits);
}

/**
 * Pure. Slash-less site paths per group: legislators → legislatorPath(view.slug), bills →
 * billPath(view.routeKey), votes → votePath(view.routeKey). Sorted by code unit within a group for
 * byte-identical rebuilds. Throws WebRouteKeyInvalidError as the routes would.
 */
export function sitemapPathsByGroup(
  pages: SitePages,
): Readonly<Record<SitemapGroup, readonly `/${string}`[]>> {
  return {
    pages: sortedPaths(STATIC_SITEMAP_PATHS),
    legislators: sortedPaths(pages.legislators.map((view) => legislatorPath(view.slug))),
    bills: sortedPaths(pages.bills.map((view) => billPath(view.routeKey))),
    votes: sortedPaths(pages.votes.map((view) => votePath(view.routeKey))),
  };
}
