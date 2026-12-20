/**
 * The build's one SitePages, memoised per process like getBuildDatabase(): every page route's
 * getStaticPaths awaits it, so all routes render from one snapshot. A failure is not retried.
 */
import { createLogger } from '@just-us/shared';
import { getBuildDatabase } from './build-database.js';
import { LEGISLATOR_PAGE_LIMITS } from './read-models/legislator-page-limits.js';
import { readSitePages, type SitePages } from './read-models/read-site-pages.js';
import { loadWebEnvironment } from './web-environment.js';

// A failed read stays cached for the life of the process: every later call gets the same rejection
// and nothing retries. Right for a build (one process, one snapshot, fail loudly); a long-lived
// process (the dev server) must be restarted after the database problem is fixed.
let sitePages: Promise<SitePages> | undefined;

/** Reads every page's data once per process (≈ 3 s on dev). Each call returns the same promise. */
export function getSitePages(): Promise<SitePages> {
  sitePages ??= (async () => {
    const startedAt = performance.now();
    const pages = await readSitePages(await getBuildDatabase(), LEGISLATOR_PAGE_LIMITS);
    // One line per build: its count proves the routes share one module instance (one snapshot).
    createLogger({
      level: loadWebEnvironment().LOG_LEVEL,
      stream: 'stderr',
      bindings: { component: 'web-build' },
    }).info(
      {
        durationMillis: Math.round(performance.now() - startedAt),
        legislators: pages.legislators.length,
        bills: pages.bills.length,
        votes: pages.votes.length,
      },
      'read site pages',
    );
    return pages;
  })();
  return sitePages;
}
