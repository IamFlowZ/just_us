/**
 * `@just-us/geo`: an Indiana resident's address → their four districts and five legislators, and
 * what those legislators did lately. What M2 needs, and nothing speculative; the geocoder client
 * and the resolver stay module-level.
 */
export {
  type AddressInput,
  INVALID_ADDRESS_REASONS,
  type InvalidAddressInput,
  type InvalidAddressReason,
  parseAddressInput,
} from './address-input.js';
export { GEOCODER_BENCHMARKS, type GeocoderBenchmark } from './census/geocoder-constants.js';
export type { MatchedAddress } from './census/geocoder-response-schema.js';
export {
  CENSUS_DISTRICT_SEATS,
  type CensusDistrictSeat,
  DISTRICT_SEATS,
  type DistrictCodeSet,
  type DistrictSeat,
  SEATS_PER_DISTRICT,
} from './districts/district-seats.js';
export {
  type AddressMatchMiss,
  type BenchmarksTried,
  type CensusGeoidSet,
  type CensusMapVintage,
  type DistrictResolution,
  type DistrictResolutionError,
  RESOLUTION_MISS_KINDS,
  type ResolutionMiss,
  type ResolutionMissKind,
  type ResolvedDistrictCodes,
} from './districts/resolve-districts.js';
export {
  CENSUS_CONTRACT_VIOLATIONS,
  type CensusContractDetail,
  type CensusContractViolation,
  CensusGeographyContractError,
  DISTRICT_REFERENCE_PROBLEMS,
  DistrictReferenceError,
  type DistrictReferenceProblem,
  GEO_ERROR_CODES,
  type GeoErrorCode,
  LOOKUP_INTERRUPTION_PHASES,
  LookupInterruptedError,
  type LookupInterruptionPhase,
} from './errors.js';
export {
  type CurrentLegislator,
  type DistrictRepresentation,
  type DistrictSummary,
  type DistrictsBySeat,
  isRosterComplete,
  type LegislatorLookup,
  listCurrentLegislators,
  listRepresentations,
} from './lookup/assemble-legislator-lookup.js';
export { INDIANA_CIVIL_TIME_ZONE, indianaCalendarDate } from './lookup/indiana-calendar-date.js';
export {
  type AddressLookup,
  type AddressLookupDependencies,
  type AddressLookupOptions,
  type DatabaseSource,
  type DistrictLookupOptions,
  lookupLegislatorsForAddress,
  lookupLegislatorsForDistricts,
} from './lookup/lookup-legislators.js';
export {
  ADDRESS_LIST_NAMES,
  describeNoMatchGuidance,
  NO_MATCH_EXAMPLE_ADDRESS,
  NO_MATCH_EXAMPLE_INTERSECTION,
  NO_MATCH_GUIDANCE_EXAMPLES,
  type NoMatchGuidance,
} from './lookup/no-match-guidance.js';
export {
  listRecentSponsorships,
  listRecentVotePositions,
  MAX_RECENT_ACTIVITY_LIMIT,
  type RecentSponsorship,
  type RecentVotePosition,
} from './lookup/recent-activity.js';
export { checkZipCorrection, ZIP_CHECKS, type ZipCheck } from './lookup/zip-correction.js';
