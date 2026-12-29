/**
 * Whether residents can sign up for the email digest (M4-01). One environment variable of the BUILD decides it for
 * everything a release says and does: the form on the results page, /subscribe, and the methodology page. It is
 * built in, like SITE_ORIGIN, so a static page and a route of one release can never disagree. On the server it is
 * set in host.env, and `just-us-site-release --force` builds a release with the new value.
 *
 * Confirm and unsubscribe links work either way: people who signed up before keep them.
 *
 * Imports nothing from the workspace, because astro.config.ts loads it (see site-origin.ts).
 */
export const DIGEST_SIGNUP_VARIABLE = 'DIGEST_SIGNUP_OPEN' as const;

/** The code astro.config.ts puts in front of its message. */
export const DIGEST_SIGNUP_INVALID_CODE = 'WEB_DIGEST_SIGNUP_OPEN_INVALID' as const;

export type DigestSignupResolution =
  | { readonly kind: 'configured'; readonly isOpen: boolean }
  | { readonly kind: 'invalid'; readonly problem: string };

/** Pure. Unset, blank or `false`: closed. `true`: open. Anything else is a mistake that must be loud. */
export function resolveDigestSignup(value: string | undefined): DigestSignupResolution {
  switch (value?.trim() ?? '') {
    case '':
    case 'false':
      return { kind: 'configured', isOpen: false };
    case 'true':
      return { kind: 'configured', isOpen: true };
    default:
      return {
        kind: 'invalid',
        problem: `${DIGEST_SIGNUP_VARIABLE} must be true, false or blank`,
      };
  }
}

/** Replaced by a literal in the build (`vite.define` in astro.config.ts). */
declare const __DIGEST_SIGNUP_OPEN__: boolean;

/** The value built into this release. Closed where nothing was built in, as in unit tests. */
export function isDigestSignupOpen(): boolean {
  return typeof __DIGEST_SIGNUP_OPEN__ !== 'undefined' && __DIGEST_SIGNUP_OPEN__;
}
