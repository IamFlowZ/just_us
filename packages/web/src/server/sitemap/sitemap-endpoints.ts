/**
 * Shared glue for the three prerendered endpoints (src/pages/sitemap.xml.ts,
 * sitemap-[group].xml.ts, robots.txt.ts): the build's one snapshot, its data freshness and the site
 * origin, plus the responses. Astro writes each response body to the file its route names (C1);
 * the content types matter only on the dev server, because Caddy types the files by extension.
 */
import type { APIContext } from 'astro';
import { getBuildDatabase } from '../build-database.js';
import { readDataFreshness } from '../data-freshness.js';
import { type IsoInstant, toIsoInstant } from '../read-models/view-primitives.js';
import { getSitePages } from '../site-pages.js';
import { SITEMAP_GROUPS, type SitemapGroup } from './sitemap-groups.js';
import { sitemapPathsByGroup } from './sitemap-paths.js';

/** The build's sitemap inputs: one snapshot, freshness (loaded → instant, never-loaded → null), and the origin. */
export interface SitemapInputs {
  readonly pathsByGroup: Readonly<Record<SitemapGroup, readonly `/${string}`[]>>;
  /** The groups with at least one path, in SITEMAP_GROUPS order: the files the build emits. */
  readonly nonEmptyGroups: readonly SitemapGroup[];
  readonly lastModified: IsoInstant | null;
  /** Astro's site origin, no trailing slash ('https://example.invalid' when SITE_ORIGIN is unset). */
  readonly origin: string;
}

/** The groups with at least one path, in SITEMAP_GROUPS order. */
export function nonEmptySitemapGroups(
  pathsByGroup: Readonly<Record<SitemapGroup, readonly string[]>>,
): readonly SitemapGroup[] {
  return SITEMAP_GROUPS.filter((group) => pathsByGroup[group].length > 0);
}

/** Astro's `site` as a bare origin. Throws when it is unset: the config always sets it (C5). */
export function siteOriginOf(context: Pick<APIContext, 'site'>): string {
  if (context.site === undefined) {
    throw new Error('impossible: Astro site is not set');
  }
  return context.site.origin;
}

/** Reads the snapshot (memoised per build) and the freshness. Errors propagate with their codes. */
export async function readSitemapInputs(context: Pick<APIContext, 'site'>): Promise<SitemapInputs> {
  const origin = siteOriginOf(context);
  const pathsByGroup = sitemapPathsByGroup(await getSitePages());
  const freshness = await readDataFreshness(await getBuildDatabase());
  return {
    pathsByGroup,
    nonEmptyGroups: nonEmptySitemapGroups(pathsByGroup),
    lastModified:
      freshness.kind === 'loaded' ? toIsoInstant(freshness.lastSuccessfulRunFinishedAt) : null,
    origin,
  };
}

export const XML_CONTENT_TYPE = 'application/xml; charset=utf-8' as const;
export const TEXT_CONTENT_TYPE = 'text/plain; charset=utf-8' as const;

/** Response with Content-Type 'application/xml; charset=utf-8' (dev server only; Caddy types the file by extension). */
export function xmlResponse(body: string): Response {
  return new Response(body, { headers: { 'Content-Type': XML_CONTENT_TYPE } });
}

/** Response with Content-Type 'text/plain; charset=utf-8'. */
export function textResponse(body: string): Response {
  return new Response(body, { headers: { 'Content-Type': TEXT_CONTENT_TYPE } });
}
