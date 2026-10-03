/**
 * The Census Geocoder requests, fixed in code. Changing any of these values can move residents
 * between districts, so each change is a reviewed code change, never configuration.
 */

/**
 * The Census address-range snapshots ("benchmarks") an address may be matched against, in cascade
 * order. These are our names, not the Census's: they appear in DistrictResolution, misses, --json and
 * log lines. ACS and LUCA benchmarks stay out on purpose (M1-14 design §3.7).
 */
export const GEOCODER_BENCHMARKS = ['current', 'census2020'] as const;

/** One of {@link GEOCODER_BENCHMARKS}. */
export type GeocoderBenchmark = (typeof GEOCODER_BENCHMARKS)[number];

/** The benchmark every lookup tries first, and the only one a lookup ever stops at without a fallback. */
export const PRIMARY_GEOCODER_BENCHMARK = 'current' as const satisfies GeocoderBenchmark;

/** The `benchmark=` value for each (GET /geocoder/benchmarks, verified 2026-10-02). */
export const CENSUS_BENCHMARK_NAMES = {
  // id 4, the default; the Census refreshes it. The only benchmark districts are read under.
  current: 'Public_AR_Current',
  // id 2020: the frozen 2020 Census address ranges. Its own vintages hold pre-2021 maps
  // (116th Congress, 2018 legislative), so it is used for the address match only.
  census2020: 'Public_AR_Census2020',
} as const satisfies Readonly<Record<GeocoderBenchmark, string>>;

/** The only vintage district geography is ever read from (TIGERweb "Census Current", January 1, 2026 today). */
export const CENSUS_DISTRICT_VINTAGE = 'Current_Current' as const;

/** Congressional, state senate (upper) and state house (lower) districts in tigerWMS_Current. */
export const CENSUS_DISTRICT_LAYERS = '54,56,58' as const;

/** Mandatory on every request: without it the service answers text/html. */
export const CENSUS_RESPONSE_FORMAT = 'json' as const;

/** `geographies` (geocode + district lookup) for a one-line address: the Current request. */
export const CENSUS_GEOCODER_ENDPOINT =
  'https://geocoding.geo.census.gov/geocoder/geographies/onelineaddress' as const;

/** `locations` (geocode only: matched address and point, no geographies) for a one-line address. */
export const CENSUS_LOCATIONS_ENDPOINT =
  'https://geocoding.geo.census.gov/geocoder/locations/onelineaddress' as const;

/** `geographies` at a point: the Current districts at the fallback's matched point. */
export const CENSUS_POINT_GEOGRAPHIES_ENDPOINT =
  'https://geocoding.geo.census.gov/geocoder/geographies/coordinates' as const;

/**
 * The fixed query parameters of both geographies requests, set after `address` (onelineaddress) or
 * after `x`, `y` (coordinates), in exactly this order. The order is part of the URL and therefore of
 * the fixture file hash: these are M1-07's values in M1-07's order, so every recorded onelineaddress
 * fixture keeps its file name.
 */
export const CENSUS_GEOCODER_FIXED_QUERY = [
  ['benchmark', CENSUS_BENCHMARK_NAMES[PRIMARY_GEOCODER_BENCHMARK]],
  ['vintage', CENSUS_DISTRICT_VINTAGE],
  ['layers', CENSUS_DISTRICT_LAYERS],
  ['format', CENSUS_RESPONSE_FORMAT],
] as const satisfies ReadonlyArray<readonly [string, string]>;

/** The service answers HTTP 400 for empty or longer input; parseAddressInput rejects both first. */
export const CENSUS_ONELINE_ADDRESS_MAX_LENGTH = 100;
