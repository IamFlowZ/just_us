/**
 * The requests `@just-us/geo` makes: GETs to the Census Geocoder through the shared HttpClient,
 * whose Census host policy (resolved per hostname, so it covers every path) supplies the rate limit
 * (2 req/s), the timeout (10 s per attempt), the single retry, query-free endpoints in every log
 * line and error, and withheld body previews. The three URL builders are the only places in the
 * package that reveal an address or a matched point, and each reveals it only into a URL the
 * HttpClient sees.
 */
import { type HttpClient, requireHttpSuccess } from '@just-us/shared';
import type { AddressInput } from '../address-input.js';
import {
  CENSUS_BENCHMARK_NAMES,
  CENSUS_GEOCODER_ENDPOINT,
  CENSUS_GEOCODER_FIXED_QUERY,
  CENSUS_LOCATIONS_ENDPOINT,
  CENSUS_POINT_GEOGRAPHIES_ENDPOINT,
  CENSUS_RESPONSE_FORMAT,
  type GeocoderBenchmark,
} from './geocoder-constants.js';
import {
  type GeocoderResponse,
  geocoderResponseSchema,
  type LocationsResponse,
  locationsResponseSchema,
  type MatchedPoint,
  type PointGeographiesResponse,
  pointGeographiesResponseSchema,
} from './geocoder-response-schema.js';

/**
 * Pure. `address` first, then CENSUS_GEOCODER_FIXED_QUERY in order, form-encoded by URLSearchParams
 * (spaces → '+', commas → '%2C'). Reveals the address only into a URL the HttpClient sees, whose
 * Census policy never logs the query string.
 */
export function buildGeocoderUrl(address: AddressInput): URL {
  const url = new URL(CENSUS_GEOCODER_ENDPOINT);
  url.searchParams.append('address', address.reveal());
  for (const [name, value] of CENSUS_GEOCODER_FIXED_QUERY) {
    url.searchParams.append(name, value);
  }
  return url;
}

/** Options for every geocoder call. */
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

/**
 * Pure. `address`, then `benchmark=<CENSUS_BENCHMARK_NAMES[benchmark]>`, then `format=json`. There is no
 * vintage or layers, because locations returns no geographies. Reveals the address only into a URL
 * the HttpClient sees.
 *   …/locations/onelineaddress?address=200+W+Washington+St%2C+Indianapolis%2C+IN+46204&benchmark=Public_AR_Census2020&format=json
 */
export function buildLocationsUrl(address: AddressInput, benchmark: GeocoderBenchmark): URL {
  const url = new URL(CENSUS_LOCATIONS_ENDPOINT);
  url.searchParams.append('address', address.reveal());
  url.searchParams.append('benchmark', CENSUS_BENCHMARK_NAMES[benchmark]);
  url.searchParams.append('format', CENSUS_RESPONSE_FORMAT);
  return url;
}

/**
 * One GET through the shared client, under the same Census host policy as geocodeAddress: the
 * benchmark's address match only (matched address and point, never geographies). "No match" is
 * data and is never retried. Throws M1-03's errors unchanged, plus HttpMissError from
 * requireHttpSuccess.
 */
export async function locateAddress(
  http: HttpClient,
  address: AddressInput,
  benchmark: GeocoderBenchmark,
  options: GeocodeOptions = {},
): Promise<LocationsResponse> {
  const result = await http.getJson(
    buildLocationsUrl(address, benchmark),
    locationsResponseSchema,
    {
      signal: options.signal,
    },
  );
  return requireHttpSuccess(result).value;
}

/**
 * Pure. `x`, then `y`, then CENSUS_GEOCODER_FIXED_QUERY: Public_AR_Current, Current_Current,
 * 54,56,58, json. This is the only place a MatchedPoint is revealed.
 *   …/geographies/coordinates?x=-86.161791915136&y=39.767217599485&benchmark=Public_AR_Current&vintage=Current_Current&layers=54%2C56%2C58&format=json
 */
export function buildPointGeographiesUrl(point: MatchedPoint): URL {
  const url = new URL(CENSUS_POINT_GEOGRAPHIES_ENDPOINT);
  url.searchParams.append('x', point.x.reveal());
  url.searchParams.append('y', point.y.reveal());
  for (const [name, value] of CENSUS_GEOCODER_FIXED_QUERY) {
    url.searchParams.append(name, value);
  }
  return url;
}

/**
 * One GET: the Current-vintage district layers at `point`. The Census host policy keeps x and y out
 * of every log line, error and meta.endpoint, and withholds body previews. Throws M1-03's errors
 * unchanged, plus HttpMissError from requireHttpSuccess.
 */
export async function lookUpDistrictGeographiesAtPoint(
  http: HttpClient,
  point: MatchedPoint,
  options: GeocodeOptions = {},
): Promise<PointGeographiesResponse> {
  const result = await http.getJson(
    buildPointGeographiesUrl(point),
    pointGeographiesResponseSchema,
    { signal: options.signal },
  );
  return requireHttpSuccess(result).value;
}
