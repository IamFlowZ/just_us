/**
 * The benchmark cascade as pure decisions: after each Census answer, which request comes next, or the
 * outcome. lookup/resolve-districts-for-address.ts executes it. Current's answer decides almost
 * everything. Only a Current no-match leads to the fallback benchmark, and only for the address match:
 * districts always come from the Current vintage.
 */
import { type Err, err, type Result } from '@just-us/shared';
import {
  type GeocoderBenchmark,
  PRIMARY_GEOCODER_BENCHMARK,
} from '../census/geocoder-constants.js';
import type {
  GeocoderResponse,
  LocatedAddressMatch,
  LocationsResponse,
} from '../census/geocoder-response-schema.js';
import {
  type DistrictResolution,
  type ResolutionMiss,
  resolveDistricts,
} from './resolve-districts.js';

/**
 * The one benchmark tried after Current: the frozen 2020 Census ranges. ACS and LUCA stay out: no
 * evidence for them, and a third request would break the two-request budget (M1-14 design §3.7).
 */
export const FALLBACK_BENCHMARK = 'census2020' as const satisfies GeocoderBenchmark;

/** What a final no-match has searched, in order. Frozen, because misses hand it out as is. */
export const CASCADE_BENCHMARKS: readonly [
  typeof PRIMARY_GEOCODER_BENCHMARK,
  typeof FALLBACK_BENCHMARK,
] = Object.freeze([PRIMARY_GEOCODER_BENCHMARK, FALLBACK_BENCHMARK] as const);

/** After the Current geographies request. */
export type AfterCurrentGeocode =
  | { readonly next: 'finish'; readonly outcome: Result<DistrictResolution, ResolutionMiss> }
  | { readonly next: 'locate-address'; readonly benchmark: typeof FALLBACK_BENCHMARK };

/**
 * Pure. With no match at all, the next step locates the address in the fallback benchmark. Anything
 * else finishes with M1-07's resolution tagged 'current':
 * - one match: resolved, or outside-indiana / layer-missing / placeholder-district;
 * - 2..50 matches: ambiguous. The resident has to fix ambiguity, and another address list would only
 *   add candidates.
 * Throws CensusGeographyContractError exactly as resolveDistricts does.
 */
export function planAfterCurrentGeocode(response: GeocoderResponse): AfterCurrentGeocode {
  return response.addressMatches.length === 0
    ? Object.freeze({ next: 'locate-address', benchmark: FALLBACK_BENCHMARK })
    : Object.freeze({ next: 'finish', outcome: resolveDistricts(response) });
}

/** After the fallback benchmark's locations request. */
export type AfterFallbackLocation =
  | { readonly next: 'finish'; readonly outcome: Err<ResolutionMiss> }
  | {
      readonly next: 'look-up-districts-at-point';
      /** Holds the point. It goes from here to the executor's URL builder and nowhere else. */
      readonly location: LocatedAddressMatch;
      readonly benchmark: typeof FALLBACK_BENCHMARK;
    };

/**
 * Pure.
 * - None: no-match { benchmarksTried: CASCADE_BENCHMARKS }.
 * - 2..50: ambiguous { matchCount, benchmark: 'census2020' }. The candidates and their points are
 *   dropped, and no coordinates request follows.
 * - One: look up the Current districts at its point.
 */
export function planAfterFallbackLocation(response: LocationsResponse): AfterFallbackLocation {
  const [location, ...otherLocations] = response.addressMatches;
  if (location === undefined) {
    return Object.freeze({
      next: 'finish',
      outcome: err(Object.freeze({ kind: 'no-match', benchmarksTried: CASCADE_BENCHMARKS })),
    });
  }
  if (otherLocations.length > 0) {
    return Object.freeze({
      next: 'finish',
      outcome: err(
        Object.freeze({
          kind: 'ambiguous',
          matchCount: response.addressMatches.length,
          benchmark: FALLBACK_BENCHMARK,
        }),
      ),
    });
  }
  return Object.freeze({
    next: 'look-up-districts-at-point',
    location,
    benchmark: FALLBACK_BENCHMARK,
  });
}
