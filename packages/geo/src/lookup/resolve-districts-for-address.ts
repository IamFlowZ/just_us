/**
 * The benchmark cascade's executor: the side-effecting half of districts/benchmark-cascade.ts. It
 * lives here, not in census/, because it combines the client with the resolver and census/ never
 * imports districts/.
 */
import type { HttpClient, Result } from '@just-us/shared';
import type { AddressInput } from '../address-input.js';
import {
  type GeocodeOptions,
  geocodeAddress,
  locateAddress,
  lookUpDistrictGeographiesAtPoint,
} from '../census/geocoder-client.js';
import {
  planAfterCurrentGeocode,
  planAfterFallbackLocation,
} from '../districts/benchmark-cascade.js';
import {
  type DistrictResolution,
  type ResolutionMiss,
  resolveDistrictsAtPoint,
} from '../districts/resolve-districts.js';

/**
 * Address → districts through the benchmark cascade, using the Census only (no database). There are
 * at most three requests, visible as the three awaits below: Current geographies; then, only on a
 * Current no-match, the fallback location; then, only on exactly one fallback match, the Current
 * geographies at its point. The point lives in a local of this function and nowhere else. Any thrown
 * error propagates unchanged: a failed fallback request is never turned into a no-match.
 */
export async function resolveDistrictsForAddress(
  http: HttpClient,
  address: AddressInput,
  options: GeocodeOptions = {},
): Promise<Result<DistrictResolution, ResolutionMiss>> {
  const afterCurrent = planAfterCurrentGeocode(await geocodeAddress(http, address, options));
  if (afterCurrent.next === 'finish') {
    return afterCurrent.outcome;
  }
  const afterFallback = planAfterFallbackLocation(
    await locateAddress(http, address, afterCurrent.benchmark, options),
  );
  if (afterFallback.next === 'finish') {
    return afterFallback.outcome;
  }
  const { location, benchmark } = afterFallback;
  return resolveDistrictsAtPoint(
    await lookUpDistrictGeographiesAtPoint(http, location.point, options),
    { matchedAddress: location.matchedAddress, benchmark },
  );
}
