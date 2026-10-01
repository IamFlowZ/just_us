/**
 * The one request `@just-us/geo` makes: a GET to the Census Geocoder through the shared
 * HttpClient, whose Census host policy supplies the rate limit (2 req/s), the timeout (10 s per
 * attempt), the single retry, and query-free endpoints in every log line and error.
 */
import { type HttpClient, requireHttpSuccess } from '@just-us/shared';
import type { AddressInput } from '../address-input.js';
import { CENSUS_GEOCODER_ENDPOINT, CENSUS_GEOCODER_FIXED_QUERY } from './geocoder-constants.js';
import { type GeocoderResponse, geocoderResponseSchema } from './geocoder-response-schema.js';

/**
 * Pure. `address` first, then CENSUS_GEOCODER_FIXED_QUERY in order, form-encoded by URLSearchParams
 * (spaces → '+', commas → '%2C'). One of the two places in the package that reveal an address: the
 * URL goes only to the HttpClient, whose Census policy never logs the query string.
 */
export function buildGeocoderUrl(address: AddressInput): URL {
  const url = new URL(CENSUS_GEOCODER_ENDPOINT);
  url.searchParams.append('address', address.reveal());
  for (const [name, value] of CENSUS_GEOCODER_FIXED_QUERY) {
    url.searchParams.append(name, value);
  }
  return url;
}

/** Options for {@link geocodeAddress}. */
export interface GeocodeOptions {
  /** Ctrl-C in the CLI; aborts the request and any backoff sleep. */
  readonly signal?: AbortSignal | undefined;
}

/**
 * One GET through the shared client: Census host policy 2 req/s, 10 s per attempt, 2 attempts,
 * query string never logged. Returns the parsed, privacy-minimal response. "No match" is data
 * (addressMatches: []), not an error, and is never retried. Throws M1-03's errors unchanged
 * (HttpRetryExhaustedError, HttpStatusError, HttpSchemaMismatchError, HttpAbortedError), plus
 * HttpMissError from requireHttpSuccess for a 3xx, 404 or HTML body, none of which a healthy
 * geocoder sends.
 */
export async function geocodeAddress(
  http: HttpClient,
  address: AddressInput,
  options: GeocodeOptions = {},
): Promise<GeocoderResponse> {
  const result = await http.getJson(buildGeocoderUrl(address), geocoderResponseSchema, {
    signal: options.signal,
  });
  return requireHttpSuccess(result).value;
}
