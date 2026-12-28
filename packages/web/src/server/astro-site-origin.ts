/**
 * The build's public origin, read from Astro's `site`. Apart from the sitemap endpoints that also use
 * it because the base layout imports it, and the layout must not pull in the read models (M2-29 §2).
 */

/** Anything that carries Astro's `site`: an endpoint's APIContext or a page's Astro global. */
export interface AstroSiteHolder {
  readonly site: URL | undefined;
}

/** Astro's `site` as a bare origin. Throws when it is unset: the config always sets it (M2-15 C5). */
export function siteOriginOf(context: AstroSiteHolder): string {
  if (context.site === undefined) {
    throw new Error('impossible: Astro site is not set');
  }
  return context.site.origin;
}
