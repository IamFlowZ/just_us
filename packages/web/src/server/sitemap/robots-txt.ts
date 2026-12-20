/**
 * robots.txt (M2-15 §3.4). Everything is crawlable except the lookup's POST-only result route,
 * which is also noindex (M2-09). Staging serves the same file: its X-Robots-Tag noindex header keeps
 * it out of indexes, and a Disallow: / would stop crawlers from ever seeing that header. Pure.
 */
import { LOOKUP_RESULTS_PATH } from '../lookup/lookup-paths.js';
import { SITEMAP_INDEX_PATH } from './sitemap-groups.js';
import { absoluteUrl } from './sitemap-xml.js';

/** 'User-agent: *\nDisallow: /lookup/results\n\nSitemap: {origin}/sitemap.xml\n'. */
export function renderRobotsTxt(origin: string): string {
  return [
    'User-agent: *',
    // Disallowed outright, not left to its noindex: it answers POST only and nothing links to it, so a
    // crawler that fetches it gets nothing worth indexing, only a redirect to the form.
    `Disallow: ${LOOKUP_RESULTS_PATH}`,
    '',
    `Sitemap: ${absoluteUrl(origin, SITEMAP_INDEX_PATH)}`,
    '',
  ].join('\n');
}
