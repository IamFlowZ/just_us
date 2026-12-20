/**
 * Pure parts of src/fetch.ts, the handler that runs before Astro's routing (M2-09 defect D2). The
 * rule: no response from this server ever echoes a request URL. Astro's trailing-slash redirect
 * (and the Node adapter's, for static directories) copies the query string into `Location` and the
 * request URL into its HTML body, before middleware or the lookup handler can see the request, so a
 * typed address could come back in a header. trailingSlash is 'ignore' (astro.config.ts) to stop
 * both; this module covers what remains.
 */
import { LOOKUP_FORM_PATH, LOOKUP_RESULTS_PATH } from './lookup/lookup-paths.js';

const REDIRECT_STATUS_MIN = 300;
const REDIRECT_STATUS_MAX = 399;
const SEE_OTHER = 303;
const REPEATED_SLASHES = /\/{2,}/g;
/** '/lookup/results' followed by one or more slashes: the variants the lookup handler never sees. */
const LOOKUP_RESULTS_WITH_TRAILING_SLASH = /^\/lookup\/results\/+$/;

/** The request path as Astro routes it: repeated slashes collapsed. */
function routedPathname(request: Request): string {
  return new URL(request.url).pathname.replace(REPEATED_SLASHES, '/');
}

/**
 * A bare 303 to the form for any request to /lookup/results with trailing slashes (clean or not:
 * the form posts to the exact path). Undefined for everything else, including the exact path, which
 * handleLookupRequest answers and logs. Carries no part of the request.
 */
export function guardLookupResultsVariants(request: Request): Response | undefined {
  const pathname = routedPathname(request);
  if (pathname === LOOKUP_RESULTS_PATH || !LOOKUP_RESULTS_WITH_TRAILING_SLASH.test(pathname)) {
    return undefined;
  }
  return new Response(null, {
    status: SEE_OTHER,
    headers: { Location: LOOKUP_FORM_PATH, 'Cache-Control': 'no-store' },
  });
}

/** `location` without its query string and fragment ('/a/?x=1#y' → '/a/'). */
export function stripQueryAndFragment(location: string): string {
  return location.split(/[?#]/, 1)[0] ?? '';
}

/**
 * Any redirect, rebuilt with no body and a Location stripped of query and fragment (Astro's
 * redirect body quotes the request URL). Other responses pass through untouched.
 */
export function withoutEchoedUrl(response: Response): Response {
  if (response.status < REDIRECT_STATUS_MIN || response.status > REDIRECT_STATUS_MAX) {
    return response;
  }
  const headers = new Headers(response.headers);
  const location = headers.get('location');
  if (location !== null) {
    headers.set('location', stripQueryAndFragment(location));
  }
  headers.delete('content-length');
  headers.delete('content-type');
  return new Response(null, { status: response.status, headers });
}
