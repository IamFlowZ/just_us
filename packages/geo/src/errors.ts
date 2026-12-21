/**
 * Errors `@just-us/geo` throws on purpose. Two mean "stop and alert an operator": an upstream
 * contract changed, or our reference data disagrees with the request. The third means the caller
 * interrupted a lookup (Ctrl-C) after the Census had answered. Expected outcomes (no match,
 * ambiguous input, a missing layer) are returned as data instead (`ResolutionMiss`). No class has a
 * slot that could hold an address: they are built only from layer keys, field names, GEOIDs,
 * BASENAMEs, district codes and fixed phase names.
 */
import { assertNever, JustUsError } from '@just-us/shared';
import type { CensusDistrictSeat } from './districts/district-seats.js';

/** Stable codes for the errors `@just-us/geo` throws (package prefix `GEO_`). */
export const GEO_ERROR_CODES = {
  GEO_CENSUS_CONTRACT_VIOLATION: 'GEO_CENSUS_CONTRACT_VIOLATION',
  GEO_DISTRICT_REFERENCE: 'GEO_DISTRICT_REFERENCE',
  GEO_LOOKUP_INTERRUPTED: 'GEO_LOOKUP_INTERRUPTED',
} as const;

/** One of {@link GEO_ERROR_CODES}. */
export type GeoErrorCode = (typeof GEO_ERROR_CODES)[keyof typeof GEO_ERROR_CODES];

/** The ways a Census response can contradict the contract resolution relies on. */
export const CENSUS_CONTRACT_VIOLATIONS = [
  /** Two keys match one seat's layer ('119th …' and '120th …'). */
  'duplicate-layer',
  /** A district layer holds more than one feature for one point. */
  'multiple-features',
  /** GEOID or BASENAME missing or not a string. */
  'malformed-feature',
  /** CDSESSN missing or ≠ the Congress number in the layer key. */
  'congress-session-mismatch',
  /** STATE ≠ GEOID prefix, or BASENAME ≠ the seeded number for that GEOID. */
  'inconsistent-feature',
  /** An Indiana GEOID with no seeded district ('1810', '18051'). */
  'unknown-district',
] as const;

/** One of {@link CENSUS_CONTRACT_VIOLATIONS}. */
export type CensusContractViolation = (typeof CENSUS_CONTRACT_VIOLATIONS)[number];

/** Log-safe by construction: layer keys, field names, GEOIDs, BASENAMEs, zod issue paths and codes. */
export type CensusContractDetail = Readonly<
  Record<string, string | number | ReadonlyArray<string>>
>;

/** Where an operator reads about the layer contract and its drift. */
const CENSUS_CONTRACT_REFERENCE = 'docs/research/census-geocoder-and-indiana-context.md §A5';

/** Rendering of a missing detail field; only reachable if a caller forgets one. */
const MISSING_DETAIL = '(unknown)';

function isStringList(
  value: string | number | ReadonlyArray<string>,
): value is ReadonlyArray<string> {
  return typeof value === 'object';
}

function detailText(detail: CensusContractDetail, key: string): string {
  const value = detail[key];
  if (value === undefined) {
    return MISSING_DETAIL;
  }
  return isStringList(value) ? value.join('; ') : String(value);
}

function quotedList(detail: CensusContractDetail, key: string): string {
  const value = detail[key];
  if (value === undefined || !isStringList(value)) {
    return MISSING_DETAIL;
  }
  return value.map((item) => `"${item}"`).join(' and ');
}

function describeInconsistentFeature(detail: CensusContractDetail): string {
  const layer = `layer "${detailText(detail, 'layerKey')}"`;
  if (Object.hasOwn(detail, 'state')) {
    return `${layer} has STATE "${detailText(detail, 'state')}" but GEOID "${detailText(detail, 'geoid')}"`;
  }
  return `${layer} has BASENAME "${detailText(detail, 'basename')}" but GEOID "${detailText(detail, 'geoid')}" is district ${detailText(detail, 'expectedNumber')}`;
}

function describeCensusContractViolation(
  violation: CensusContractViolation,
  seat: CensusDistrictSeat,
  detail: CensusContractDetail,
): string {
  const layer = `layer "${detailText(detail, 'layerKey')}"`;
  switch (violation) {
    case 'duplicate-layer':
      return `layers ${quotedList(detail, 'layerKeys')} both match the ${seat} layer-name pattern`;
    case 'multiple-features':
      return `${layer} holds ${detailText(detail, 'featureCount')} features for one point`;
    case 'malformed-feature':
      return `${layer} has a malformed feature (${detailText(detail, 'issues')})`;
    case 'congress-session-mismatch':
      return !Object.hasOwn(detail, 'cdsessn')
        ? `${layer} has no CDSESSN`
        : `${layer} has CDSESSN "${detailText(detail, 'cdsessn')}"`;
    case 'inconsistent-feature':
      return describeInconsistentFeature(detail);
    case 'unknown-district':
      return `${layer} names GEOID "${detailText(detail, 'geoid')}", which is not a seeded Indiana district`;
    default:
      return assertNever(violation, 'Unhandled Census contract violation');
  }
}

/**
 * The Census response contradicts the contract resolution relies on. That means an upstream
 * change, so an operator must act. Message example:
 * 'Census geocoder broke the district-layer contract (congress-session-mismatch, congressional):
 *  layer "121st Congressional Districts" has CDSESSN "120". See docs/research/census-geocoder-and-indiana-context.md §A5.'
 * context: { violation, seat, ...detail }. The matched address is never an input to this class.
 */
export class CensusGeographyContractError extends JustUsError<
  typeof GEO_ERROR_CODES.GEO_CENSUS_CONTRACT_VIOLATION
> {
  readonly violation: CensusContractViolation;
  readonly seat: CensusDistrictSeat;
  readonly detail: CensusContractDetail;

  constructor(input: {
    readonly violation: CensusContractViolation;
    readonly seat: CensusDistrictSeat;
    readonly detail: CensusContractDetail;
  }) {
    const detail: CensusContractDetail = Object.freeze({ ...input.detail });
    super({
      code: GEO_ERROR_CODES.GEO_CENSUS_CONTRACT_VIOLATION,
      message: `Census geocoder broke the district-layer contract (${input.violation}, ${input.seat}): ${describeCensusContractViolation(input.violation, input.seat, detail)}. See ${CENSUS_CONTRACT_REFERENCE}.`,
      context: { ...detail, violation: input.violation, seat: input.seat },
    });
    this.violation = input.violation;
    this.seat = input.seat;
    this.detail = detail;
  }
}

/** The ways our `districts` reference data can disagree with a request. */
export const DISTRICT_REFERENCE_PROBLEMS = ['not-found', 'wrong-kind', 'geoid-mismatch'] as const;

/** One of {@link DISTRICT_REFERENCE_PROBLEMS}. */
export type DistrictReferenceProblem = (typeof DISTRICT_REFERENCE_PROBLEMS)[number];

/** Constructor input for {@link DistrictReferenceError}. */
export interface DistrictReferenceErrorInput {
  readonly problem: DistrictReferenceProblem;
  readonly codes: ReadonlyArray<string>;
  readonly cycle: string;
  /**
   * Problem-specific, log-safe fields. wrong-kind: `expectedKind`, `actualKind` (descriptions such
   * as 'congressional district'). geoid-mismatch: `storedCensusGeoid`, `censusGeoid`.
   */
  readonly detail?: Readonly<Record<string, string>> | undefined;
}

/** How an operator fixes a missing or stale `districts` row. */
const SEED_REFERENCE_DATA_HINT = 'Seed reference data: just db-seed (npm run -w @just-us/db seed).';

function describeDistrictReferenceProblem(input: DistrictReferenceErrorInput): string {
  const detail = input.detail ?? {};
  const field = (key: string): string => detail[key] ?? MISSING_DETAIL;
  const codes = input.codes.join(', ');
  switch (input.problem) {
    case 'not-found':
      return `No districts rows for ${codes} (cycle ${input.cycle}). ${SEED_REFERENCE_DATA_HINT}`;
    case 'wrong-kind':
      return `${codes} was passed as the ${field('expectedKind')} but is a ${field('actualKind')}.`;
    case 'geoid-mismatch':
      return `districts.census_geoid for ${codes} (cycle ${input.cycle}) is ${field('storedCensusGeoid')} but the Census returned ${field('censusGeoid')}. ${SEED_REFERENCE_DATA_HINT}`;
    default:
      return assertNever(input.problem, 'Unhandled district reference problem');
  }
}

/**
 * Our reference data disagrees with the request. Messages:
 *   not-found:      'No districts rows for IN-SD-46, IN-HD-97 (cycle 2022). Seed reference data: …'
 *   wrong-kind:     'IN-SD-46 was passed as the congressional district but is a state senate district.'
 *   geoid-mismatch: 'districts.census_geoid for IN-CD-07 (cycle 2022) is 1808 but the Census returned 1807. …'
 * context: { problem, codes, cycle, ...detail }.
 */
export class DistrictReferenceError extends JustUsError<
  typeof GEO_ERROR_CODES.GEO_DISTRICT_REFERENCE
> {
  readonly problem: DistrictReferenceProblem;
  readonly codes: ReadonlyArray<string>;
  readonly cycle: string;

  constructor(input: DistrictReferenceErrorInput) {
    const codes = Object.freeze([...input.codes]);
    super({
      code: GEO_ERROR_CODES.GEO_DISTRICT_REFERENCE,
      message: describeDistrictReferenceProblem(input),
      context: { ...input.detail, problem: input.problem, codes, cycle: input.cycle },
    });
    this.problem = input.problem;
    this.codes = codes;
    this.cycle = input.cycle;
  }
}

/** Where a lookup stood when an abort was observed after the Census answered. */
export const LOOKUP_INTERRUPTION_PHASES = [
  'after-legislator-lookup',
  'after-recent-activity',
] as const;

/** One of {@link LOOKUP_INTERRUPTION_PHASES}. */
export type LookupInterruptionPhase = (typeof LOOKUP_INTERRUPTION_PHASES)[number];

/**
 * The caller aborted (the first Ctrl-C) after the Census answered, so no HTTP call was left to
 * surface the abort. Message: 'Lookup interrupted after-recent-activity.'; context: { phase }. Exit
 * 130, like HTTP_ABORTED.
 */
export class LookupInterruptedError extends JustUsError<
  typeof GEO_ERROR_CODES.GEO_LOOKUP_INTERRUPTED
> {
  readonly phase: LookupInterruptionPhase;

  constructor(phase: LookupInterruptionPhase) {
    super({
      code: GEO_ERROR_CODES.GEO_LOOKUP_INTERRUPTED,
      message: `Lookup interrupted ${phase}.`,
      context: { phase },
    });
    this.phase = phase;
  }
}
