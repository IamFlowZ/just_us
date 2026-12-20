/**
 * The throwing form of the site-origin resolver, for code that runs inside the workspace (the
 * release CLI validates SITE_ORIGIN before it starts a build).
 */
import { SiteOriginInvalidError } from './errors.js';
import { resolveSiteConfiguration, type SiteConfiguration } from './site-origin.js';

/** Pure. Throws SiteOriginInvalidError (WEB_SITE_ORIGIN_INVALID) naming the value's problem; blank → unset. */
export function siteConfiguration(siteOrigin: string | undefined): SiteConfiguration {
  const resolution = resolveSiteConfiguration(siteOrigin);
  if (resolution.kind === 'invalid') {
    throw new SiteOriginInvalidError(resolution.value, resolution.problem);
  }
  return resolution.configuration;
}
