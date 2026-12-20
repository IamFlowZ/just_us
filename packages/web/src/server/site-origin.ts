/**
 * The site's public origin (M2-10). One environment variable, SITE_ORIGIN, decides both Astro's
 * `site` (canonical URLs) and `security.allowedDomains` (whether Astro trusts the X-Forwarded-*
 * headers Caddy sets, and therefore whether Astro.clientAddress is the visitor or 127.0.0.1;
 * M2-09 F2). Both are serialized into the build, so the build needs SITE_ORIGIN, not the server.
 *
 * This module imports nothing from the workspace: astro.config.ts loads it while Vite resolves
 * without the `development` condition, so `@just-us/*` imports would fail at config load. The
 * throwing variant with the typed error is `siteConfiguration` in site-configuration.ts.
 */
import { z } from 'zod';

/** Used when SITE_ORIGIN is unset (laptop builds, web-check): canonical URLs only, no proxy trust. */
export const UNSET_SITE_ORIGIN = 'https://example.invalid' as const;

export const SITE_ORIGIN_VARIABLE = 'SITE_ORIGIN' as const;

/** The code astro.config.ts puts in front of its message, matching SiteOriginInvalidError's. */
export const SITE_ORIGIN_INVALID_CODE = 'WEB_SITE_ORIGIN_INVALID' as const;

/** An https URL whose host is a DNS name (no IP literal, no single-label host such as localhost). */
const httpsDomainUrlSchema = z.url({ protocol: /^https$/, hostname: z.regexes.domain });

export interface SiteConfiguration {
  readonly site: string;
  /** Empty when SITE_ORIGIN is unset: Astro then trusts no forwarded header (M2-09 F2). */
  readonly allowedDomains: readonly { readonly hostname: string; readonly protocol: 'https' }[];
}

export type SiteOriginResolution =
  | { readonly kind: 'configured'; readonly configuration: SiteConfiguration }
  | { readonly kind: 'invalid'; readonly value: string; readonly problem: string };

/** Pure: the problem with a candidate origin, or undefined when it is a bare https origin. */
export function findSiteOriginProblem(value: string): string | undefined {
  if (!httpsDomainUrlSchema.safeParse(value).success) {
    return 'it must be an https URL whose host is a domain name';
  }
  const url = new URL(value);
  if (url.username !== '' || url.password !== '') {
    return 'it must not carry credentials';
  }
  if (url.port !== '' || /:\d+\/?$/.test(value)) {
    return 'it must not name a port (Caddy serves 443)';
  }
  // Checked on the text, not URL properties: M2-09's privacy audit allows exactly one reader of a
  // query string in the package (the lookup handler), and this is configuration, not a request.
  if (value.includes('?') || value.includes('#')) {
    return 'it must not have a query or fragment';
  }
  if (url.origin !== value.replace(/\/$/, '')) {
    return 'it must be a bare origin with no path';
  }
  return undefined;
}

/**
 * Pure. Unset or blank → {@link UNSET_SITE_ORIGIN} and no allowed domains. A bare https origin →
 * that origin (without a trailing slash) and one `{ hostname, protocol: 'https' }` entry. Anything
 * else → `invalid` with the problem.
 */
export function resolveSiteConfiguration(siteOrigin: string | undefined): SiteOriginResolution {
  const trimmed = siteOrigin?.trim() ?? '';
  if (trimmed === '') {
    return { kind: 'configured', configuration: { site: UNSET_SITE_ORIGIN, allowedDomains: [] } };
  }
  const problem = findSiteOriginProblem(trimmed);
  if (problem !== undefined) {
    return { kind: 'invalid', value: trimmed, problem };
  }
  const url = new URL(trimmed);
  return {
    kind: 'configured',
    configuration: {
      site: url.origin,
      allowedDomains: [{ hostname: url.hostname, protocol: 'https' }],
    },
  };
}

/** The message of an invalid origin; the value is included because an origin is public. */
export function describeSiteOriginProblem(value: string, problem: string): string {
  return `SITE_ORIGIN "${value}" is not usable: ${problem}. Expected a bare https origin such as https://staging.example.org (no path, port, query or credentials).`;
}
