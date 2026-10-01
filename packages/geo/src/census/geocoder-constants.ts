/**
 * The Census Geocoder request, fixed in code. Changing any of these values can move residents
 * between districts, so each change is a reviewed code change, never configuration.
 */

/** `geographies` (geocode + district lookup) for a one-line address. */
export const CENSUS_GEOCODER_ENDPOINT =
  'https://geocoding.geo.census.gov/geocoder/geographies/onelineaddress' as const;

/**
 * The fixed query parameters, set after `address` in exactly this order. The order is part of the
 * URL and therefore of the fixture file hash.
 */
export const CENSUS_GEOCODER_FIXED_QUERY = [
  // id 4, the default benchmark.
  ['benchmark', 'Public_AR_Current'],
  // id 4; TIGERweb "Census Current (2026)", January 1, 2026 vintage.
  ['vintage', 'Current_Current'],
  // Congressional, state senate (upper) and state house (lower) districts in tigerWMS_Current.
  ['layers', '54,56,58'],
  // Mandatory: without it the service answers text/html.
  ['format', 'json'],
] as const satisfies ReadonlyArray<readonly [string, string]>;

/** The service answers HTTP 400 for empty or longer input; parseAddressInput rejects both first. */
export const CENSUS_ONELINE_ADDRESS_MAX_LENGTH = 100;
