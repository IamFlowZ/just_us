/**
 * Whether a freshly built release may replace the current one (M2-10 §3.4). Pure over the list of
 * built files, so an empty or half-loaded database can never publish an empty site.
 */
import { PAGE_TYPE_NAMES, PAGE_TYPES } from '../../src/server/page-types.js';
import type { ReleaseManifest } from './release-manifest.js';

export interface BuiltReleaseListing {
  /** HTML files relative to client/, forward slashes. */
  readonly htmlPaths: readonly string[];
  /** server/entry.mjs exists. */
  readonly hasServerEntry: boolean;
}

/** Files every release has whatever page types exist. */
export const REQUIRED_CLIENT_FILES = ['index.html', '404.html'] as const;

/** A release with fewer than this share of the previous release's pages is refused. */
export const MINIMUM_PAGE_COUNT_RATIO = 0.5;

/**
 * Violations (an empty list means acceptable):
 * - client/index.html or client/404.html missing; server/entry.mjs missing.
 * - a page type of page-types.ts with no page. The table grows as M2-06..09 add the legislator,
 *   bill, vote and lookup types, so client/lookup/index.html becomes required with M2-09's row.
 * - fewer than half the previous release's htmlPageCount.
 */
export function checkReleaseSanity(
  next: BuiltReleaseListing,
  previous: ReleaseManifest | undefined,
): readonly string[] {
  const present = new Set(next.htmlPaths);
  const missingFiles = REQUIRED_CLIENT_FILES.filter((path) => !present.has(path)).map(
    (path) => `client/${path} is missing`,
  );
  const missingEntry = next.hasServerEntry ? [] : ['server/entry.mjs is missing'];
  const missingPageTypes = PAGE_TYPE_NAMES.filter(
    (name) => !next.htmlPaths.some((path) => PAGE_TYPES[name].builtPathPattern.test(path)),
  ).map((name) => `no page of type "${name}" was built`);
  const shrunk =
    previous !== undefined &&
    next.htmlPaths.length < previous.htmlPageCount * MINIMUM_PAGE_COUNT_RATIO
      ? [
          `only ${next.htmlPaths.length} HTML pages were built, fewer than half of release ${previous.releaseName}'s ${previous.htmlPageCount}`,
        ]
      : [];
  return [...missingFiles, ...missingEntry, ...missingPageTypes, ...shrunk];
}
