/**
 * The sitemap's split by page type (M2-15 §3.4): one sitemap file per group, listed by a sitemap
 * index at /sitemap.xml. Search Console reports indexing per submitted sitemap, so each kind of page
 * gets its own file.
 */
import type { PageTypeName } from '../page-types.js';

export const SITEMAP_GROUPS = ['pages', 'legislators', 'bills', 'votes'] as const;
export type SitemapGroup = (typeof SITEMAP_GROUPS)[number];

/**
 * Every page type decides its sitemap group, or null to stay out of the sitemap. `satisfies` makes a
 * new PAGE_TYPES row a compile error until its card decides.
 */
export const SITEMAP_GROUP_OF_PAGE_TYPE = {
  home: 'pages',
  notFound: null,
  lookup: 'pages',
  legislatorIndex: 'pages',
  methodology: 'pages',
  policyDocument: 'pages',
  legislator: 'legislators',
  bill: 'bills',
  vote: 'votes',
} as const satisfies Readonly<Record<PageTypeName, SitemapGroup | null>>;

/** The sitemap index: what robots.txt names and what is submitted to search engines. */
export const SITEMAP_INDEX_PATH = '/sitemap.xml' as const;

export const ROBOTS_TXT_PATH = '/robots.txt' as const;

const SITEMAP_GROUP_SET: ReadonlySet<string> = new Set(SITEMAP_GROUPS);

/** '/sitemap-bills.xml': at the site root, because a sitemap may only list URLs at or below its own directory. */
export function sitemapGroupPath<Group extends SitemapGroup>(
  group: Group,
): `/sitemap-${Group}.xml` {
  return `/sitemap-${group}.xml`;
}

/** Type guard over the group vocabulary. */
export function isSitemapGroup(value: string): value is SitemapGroup {
  return SITEMAP_GROUP_SET.has(value);
}

/** The Astro param of src/pages/sitemap-[group].xml.ts, parsed back; undefined for anything else. */
export function parseSitemapGroup(value: string | undefined): SitemapGroup | undefined {
  return value !== undefined && isSitemapGroup(value) ? value : undefined;
}
