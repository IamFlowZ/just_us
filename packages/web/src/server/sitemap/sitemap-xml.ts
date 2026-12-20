/**
 * The sitemap protocol's two documents (sitemaps.org 0.9), rendered as text (M2-15 §3.4). Fixed
 * layout and no build timestamp, so one snapshot always renders byte-identical files. `lastmod` is
 * the data's freshness (the latest successful ingest), not the build time. Pure.
 */
import type { IsoInstant } from '../read-models/view-primitives.js';
import { type SitemapGroup, sitemapGroupPath } from './sitemap-groups.js';

export const SITEMAP_NAMESPACE = 'http://www.sitemaps.org/schemas/sitemap/0.9' as const;
/** The protocol's limit of URLs per sitemap file. */
export const MAX_URLS_PER_SITEMAP = 50_000;
/** The protocol's limit on an uncompressed sitemap file. */
export const MAX_SITEMAP_BYTES = 50 * 1024 * 1024;

const XML_DECLARATION = '<?xml version="1.0" encoding="UTF-8"?>';

const XML_ENTITIES: Readonly<Record<string, string>> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&apos;',
};

function impossible(problem: string): never {
  throw new Error(`impossible: ${problem}`);
}

/** `${origin}${path}`; origin is Astro's validated site (no trailing slash); path starts with '/'. */
export function absoluteUrl(origin: string, path: `/${string}`): string {
  return `${origin}${path}`;
}

/** & < > " ' → entities (the protocol requires entity escaping in <loc>). */
export function escapeXmlText(text: string): string {
  return text.replaceAll(/[&<>"']/g, (character) => XML_ENTITIES[character] ?? character);
}

function asSitePath(path: string): `/${string}` {
  return path.startsWith('/')
    ? (path as `/${string}`)
    : impossible(`sitemap path ${JSON.stringify(path)} does not start with /`);
}

function entry(
  element: 'url' | 'sitemap',
  location: string,
  lastModified: IsoInstant | null,
): string {
  const lastModifiedElement =
    lastModified === null ? '' : `<lastmod>${escapeXmlText(lastModified)}</lastmod>`;
  return `<${element}><loc>${escapeXmlText(location)}</loc>${lastModifiedElement}</${element}>`;
}

/**
 * The XML declaration, then <urlset xmlns=…> with one <url><loc>…</loc>[<lastmod>…</lastmod>]</url>
 * per path, newline-separated. Throws Error('impossible: …') for zero paths or more than
 * MAX_URLS_PER_SITEMAP: callers emit only non-empty groups, and the largest group is 3,928 paths.
 */
export function renderUrlset(
  origin: string,
  paths: readonly string[],
  lastModified: IsoInstant | null,
): string {
  if (paths.length === 0) {
    impossible('a urlset needs at least one URL (empty groups are not emitted)');
  }
  if (paths.length > MAX_URLS_PER_SITEMAP) {
    impossible(`${paths.length} URLs exceed the ${MAX_URLS_PER_SITEMAP} a sitemap may list`);
  }
  return [
    XML_DECLARATION,
    `<urlset xmlns="${SITEMAP_NAMESPACE}">`,
    ...paths.map((path) => entry('url', absoluteUrl(origin, asSitePath(path)), lastModified)),
    '</urlset>',
    '',
  ].join('\n');
}

/** <sitemapindex> with one <sitemap><loc>…</loc>[<lastmod>…</lastmod>]</sitemap> per group. */
export function renderSitemapIndex(
  origin: string,
  groups: readonly SitemapGroup[],
  lastModified: IsoInstant | null,
): string {
  if (groups.length === 0) {
    impossible('a sitemap index needs at least one sitemap (the pages group is always built)');
  }
  return [
    XML_DECLARATION,
    `<sitemapindex xmlns="${SITEMAP_NAMESPACE}">`,
    ...groups.map((group) =>
      entry('sitemap', absoluteUrl(origin, sitemapGroupPath(group)), lastModified),
    ),
    '</sitemapindex>',
    '',
  ].join('\n');
}
