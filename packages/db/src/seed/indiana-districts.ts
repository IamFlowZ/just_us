/**
 * Indiana's 160 district rows: 9 congressional districts, the statewide US Senate seat pair,
 * 50 state senate districts, and 100 state house districts. Pure: builds rows, touches nothing.
 */
import type { DistrictInsert } from '../schema/people.js';

/** USPS state abbreviation stored in `districts.state`. */
export const INDIANA_STATE_CODE = 'IN';
/** Census state FIPS code for Indiana; the prefix of every district GEOID. */
export const INDIANA_STATE_FIPS = '18';
/** First election year of the current maps (drawn in 2021); bumps on redistricting. */
export const INDIANA_DISTRICT_CYCLE = '2022';
/** Seat counts fixed by the 2021 maps and the Indiana Constitution. */
export const INDIANA_CONGRESSIONAL_DISTRICT_COUNT = 9;
export const INDIANA_STATE_SENATE_DISTRICT_COUNT = 50;
export const INDIANA_STATE_HOUSE_DISTRICT_COUNT = 100;
/** The statewide pseudo-district both US senators represent. */
export const INDIANA_US_SENATE_DISTRICT_CODE = 'IN-US-SEN';
/** Display name of the statewide US Senate row. */
export const INDIANA_US_SENATE_DISTRICT_NAME = 'Indiana (statewide, U.S. Senate)';
/** Codes pad to at least two digits: `IN-HD-07`, `IN-HD-100`. */
export const DISTRICT_CODE_MINIMUM_DIGITS = 2;
/** Census GEOIDs are FIPS + 2 digits for congressional and FIPS + 3 digits for state districts. */
export const CONGRESSIONAL_GEOID_DIGITS = 2;
export const STATE_LEGISLATIVE_GEOID_DIGITS = 3;

/** 1 → '1st', 2 → '2nd', 3 → '3rd', 4 → '4th', 11 → '11th', 22 → '22nd', 113 → '113th'. */
export function formatOrdinal(value: number): string {
  if (!Number.isInteger(value) || value < 0) {
    throw new RangeError(`formatOrdinal expects a non-negative integer, got ${value}`);
  }
  const lastTwoDigits = value % 100;
  if (lastTwoDigits >= 11 && lastTwoDigits <= 13) {
    return `${value}th`;
  }
  switch (value % 10) {
    case 1:
      return `${value}st`;
    case 2:
      return `${value}nd`;
    case 3:
      return `${value}rd`;
    default:
      return `${value}th`;
  }
}

/** Zero-pads a district number to at least `minimumDigits` digits without truncating. */
export function padDistrictNumber(districtNumber: number, minimumDigits: number): string {
  if (!Number.isInteger(districtNumber) || districtNumber < 1) {
    throw new RangeError(`District numbers are positive integers, got ${districtNumber}`);
  }
  return String(districtNumber).padStart(minimumDigits, '0');
}

function rangeFromOne(count: number): ReadonlyArray<number> {
  return Array.from({ length: count }, (_, index) => index + 1);
}

/** `IN-CD-07`, GEOID `1807`, "Indiana's 7th congressional district". */
export function buildCongressionalDistrictRow(districtNumber: number): DistrictInsert {
  return {
    level: 'federal',
    chamber: 'house',
    state: INDIANA_STATE_CODE,
    number: districtNumber,
    code: `IN-CD-${padDistrictNumber(districtNumber, DISTRICT_CODE_MINIMUM_DIGITS)}`,
    censusGeoid: `${INDIANA_STATE_FIPS}${padDistrictNumber(districtNumber, CONGRESSIONAL_GEOID_DIGITS)}`,
    name: `Indiana's ${formatOrdinal(districtNumber)} congressional district`,
    cycle: INDIANA_DISTRICT_CYCLE,
  };
}

/** The one statewide "district" both US senators represent; no number and no Census GEOID. */
export function buildUsSenateDistrictRow(): DistrictInsert {
  return {
    level: 'federal',
    chamber: 'senate',
    state: INDIANA_STATE_CODE,
    number: null,
    code: INDIANA_US_SENATE_DISTRICT_CODE,
    censusGeoid: null,
    name: INDIANA_US_SENATE_DISTRICT_NAME,
    cycle: INDIANA_DISTRICT_CYCLE,
  };
}

/** `IN-SD-46`, GEOID `18046`, "Indiana Senate District 46". */
export function buildStateSenateDistrictRow(districtNumber: number): DistrictInsert {
  return {
    level: 'state',
    chamber: 'senate',
    state: INDIANA_STATE_CODE,
    number: districtNumber,
    code: `IN-SD-${padDistrictNumber(districtNumber, DISTRICT_CODE_MINIMUM_DIGITS)}`,
    censusGeoid: `${INDIANA_STATE_FIPS}${padDistrictNumber(districtNumber, STATE_LEGISLATIVE_GEOID_DIGITS)}`,
    name: `Indiana Senate District ${districtNumber}`,
    cycle: INDIANA_DISTRICT_CYCLE,
  };
}

/** `IN-HD-97`, GEOID `18097`, "Indiana House District 97". */
export function buildStateHouseDistrictRow(districtNumber: number): DistrictInsert {
  return {
    level: 'state',
    chamber: 'house',
    state: INDIANA_STATE_CODE,
    number: districtNumber,
    code: `IN-HD-${padDistrictNumber(districtNumber, DISTRICT_CODE_MINIMUM_DIGITS)}`,
    censusGeoid: `${INDIANA_STATE_FIPS}${padDistrictNumber(districtNumber, STATE_LEGISLATIVE_GEOID_DIGITS)}`,
    name: `Indiana House District ${districtNumber}`,
    cycle: INDIANA_DISTRICT_CYCLE,
  };
}

/** All 160 Indiana district rows, in code order within each kind. */
export function buildIndianaDistrictSeedRows(): ReadonlyArray<DistrictInsert> {
  return [
    ...rangeFromOne(INDIANA_CONGRESSIONAL_DISTRICT_COUNT).map(buildCongressionalDistrictRow),
    buildUsSenateDistrictRow(),
    ...rangeFromOne(INDIANA_STATE_SENATE_DISTRICT_COUNT).map(buildStateSenateDistrictRow),
    ...rangeFromOne(INDIANA_STATE_HOUSE_DISTRICT_COUNT).map(buildStateHouseDistrictRow),
  ];
}
