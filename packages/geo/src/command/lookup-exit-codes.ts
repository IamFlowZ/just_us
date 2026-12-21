/**
 * One exit code per outcome, so scripts and operators can tell a resident's typo (3–7) from an
 * upstream contract change (8) or bad reference data (9).
 */
import { assertNever, hasErrorCode, SHARED_ERROR_CODES } from '@just-us/shared';
import type { ResolutionMiss } from '../districts/resolve-districts.js';
import { GEO_ERROR_CODES } from '../errors.js';

/** Exit codes of `just lookup`. */
export const LOOKUP_EXIT_CODES = {
  resolved: 0,
  /** Any other thrown error: Census unreachable after retry, database down, env invalid, a bug. */
  failure: 1,
  /** Bad flags, missing address, invalid address (empty / over 100 characters). */
  usage: 2,
  noMatch: 3,
  ambiguousMatch: 4,
  outsideIndiana: 5,
  placeholderDistrict: 6,
  layerMissing: 7,
  /** CensusGeographyContractError, or HTTP_SCHEMA_MISMATCH from the geocoder call. */
  censusContractViolation: 8,
  /** DistrictReferenceError. */
  districtReferenceData: 9,
  /** HTTP_ABORTED or GEO_LOOKUP_INTERRUPTED after Ctrl-C (128 + SIGINT). */
  interrupted: 130,
} as const;

/** One of {@link LOOKUP_EXIT_CODES}. */
export type LookupExitCode = (typeof LOOKUP_EXIT_CODES)[keyof typeof LOOKUP_EXIT_CODES];

/** The exit code of a resolution miss. */
export function exitCodeForMiss(miss: ResolutionMiss): LookupExitCode {
  switch (miss.kind) {
    case 'no-match':
      return LOOKUP_EXIT_CODES.noMatch;
    case 'ambiguous':
      return LOOKUP_EXIT_CODES.ambiguousMatch;
    case 'outside-indiana':
      return LOOKUP_EXIT_CODES.outsideIndiana;
    case 'placeholder-district':
      return LOOKUP_EXIT_CODES.placeholderDistrict;
    case 'layer-missing':
      return LOOKUP_EXIT_CODES.layerMissing;
    default:
      return assertNever(miss, 'Unhandled resolution miss');
  }
}

/** The exit code of a thrown error, by its stable code. */
export function exitCodeForError(error: unknown): LookupExitCode {
  if (
    hasErrorCode(error, GEO_ERROR_CODES.GEO_CENSUS_CONTRACT_VIOLATION) ||
    hasErrorCode(error, SHARED_ERROR_CODES.HTTP_SCHEMA_MISMATCH)
  ) {
    return LOOKUP_EXIT_CODES.censusContractViolation;
  }
  if (hasErrorCode(error, GEO_ERROR_CODES.GEO_DISTRICT_REFERENCE)) {
    return LOOKUP_EXIT_CODES.districtReferenceData;
  }
  if (
    hasErrorCode(error, SHARED_ERROR_CODES.HTTP_ABORTED) ||
    hasErrorCode(error, GEO_ERROR_CODES.GEO_LOOKUP_INTERRUPTED)
  ) {
    return LOOKUP_EXIT_CODES.interrupted;
  }
  return LOOKUP_EXIT_CODES.failure;
}
