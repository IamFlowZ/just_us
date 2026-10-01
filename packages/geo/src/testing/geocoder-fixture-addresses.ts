/**
 * The only inputs that ever enter `census/fixtures/`: public buildings, plus one invented address
 * that does not exist. Tests and the recorder share this list, and the recorder takes no argv, so a
 * resident's address cannot reach the fixtures directory. Expected outcomes were verified live when
 * the fixtures were recorded (2026-09-27).
 */
import type { CensusDistrictSeat, DistrictCodeSet } from '../districts/district-seats.js';

/** What the recorded exchange must resolve to. */
export type GeocoderFixtureExpectation =
  | {
      readonly outcome: 'resolved';
      readonly codes: DistrictCodeSet;
      readonly censusGeoids: { readonly [Seat in CensusDistrictSeat]: string };
      /** The Census's normalized echo; public-building addresses only. */
      readonly matchedAddress: string;
    }
  | { readonly outcome: 'no-match' };

/** One fixture input and what it resolves to. */
export interface GeocoderFixtureAddress {
  /** Log-safe name of the place, used in test titles and recorder output. */
  readonly label: string;
  /** Exactly what is passed to parseAddressInput; the fixture file name hashes the resulting URL. */
  readonly input: string;
  readonly expected: GeocoderFixtureExpectation;
}

/** Indiana Statehouse (public building). */
export const STATEHOUSE_FIXTURE = {
  label: 'Indiana Statehouse',
  input: '200 W Washington St, Indianapolis, IN 46204',
  expected: {
    outcome: 'resolved',
    codes: {
      congressional: 'IN-CD-07',
      usSenate: 'IN-US-SEN',
      stateSenate: 'IN-SD-46',
      stateHouse: 'IN-HD-97',
    },
    censusGeoids: { congressional: '1807', stateSenate: '18046', stateHouse: '18097' },
    matchedAddress: '200 W WASHINGTON ST, INDIANAPOLIS, IN, 46204',
  },
} as const satisfies GeocoderFixtureAddress;

/** 101 W Ohio St, downtown Indianapolis (public/commercial building). */
export const WEST_OHIO_STREET_FIXTURE = {
  label: '101 W Ohio St, Indianapolis',
  input: '101 W Ohio St, Indianapolis, IN 46204',
  expected: {
    outcome: 'resolved',
    codes: {
      congressional: 'IN-CD-07',
      usSenate: 'IN-US-SEN',
      stateSenate: 'IN-SD-46',
      stateHouse: 'IN-HD-97',
    },
    censusGeoids: { congressional: '1807', stateSenate: '18046', stateHouse: '18097' },
    matchedAddress: '101 W OHIO ST, INDIANAPOLIS, IN, 46204',
  },
} as const satisfies GeocoderFixtureAddress;

/**
 * Allen County Courthouse, Fort Wayne (address from allencountyclerk.in.gov). Districts observed
 * live at recording; HD 82 covering central Fort Wayne agrees with the Journal Gazette.
 */
export const ALLEN_COUNTY_COURTHOUSE_FIXTURE = {
  label: 'Allen County Courthouse, Fort Wayne',
  input: '715 S Calhoun St, Fort Wayne, IN 46802',
  expected: {
    outcome: 'resolved',
    codes: {
      congressional: 'IN-CD-03',
      usSenate: 'IN-US-SEN',
      stateSenate: 'IN-SD-16',
      stateHouse: 'IN-HD-82',
    },
    censusGeoids: { congressional: '1803', stateSenate: '18016', stateHouse: '18082' },
    matchedAddress: '715 S CALHOUN ST, FORT WAYNE, IN, 46802',
  },
} as const satisfies GeocoderFixtureAddress;

/**
 * Brown County Courthouse, Nashville (address from browncounty-in.gov). Districts observed live at
 * recording; HD 62 and SD 44 both include all of Brown County per the caucus and Ballotpedia pages.
 */
export const BROWN_COUNTY_COURTHOUSE_FIXTURE = {
  label: 'Brown County Courthouse, Nashville',
  input: '20 E Main St, Nashville, IN 47448',
  expected: {
    outcome: 'resolved',
    codes: {
      congressional: 'IN-CD-09',
      usSenate: 'IN-US-SEN',
      stateSenate: 'IN-SD-44',
      stateHouse: 'IN-HD-62',
    },
    censusGeoids: { congressional: '1809', stateSenate: '18044', stateHouse: '18062' },
    matchedAddress: '20 E MAIN ST, NASHVILLE, IN, 47448',
  },
} as const satisfies GeocoderFixtureAddress;

/** Invented: no such street exists, so the Census answers 200 with no matches. */
export const NO_MATCH_FIXTURE = {
  label: 'invented no-match address',
  input: '1 Nonexistent Fixture Way, Indianapolis, IN 46204',
  expected: { outcome: 'no-match' },
} as const satisfies GeocoderFixtureAddress;

/** The five recorded inputs, in recording order. */
export const GEOCODER_FIXTURE_ADDRESSES = [
  STATEHOUSE_FIXTURE,
  WEST_OHIO_STREET_FIXTURE,
  ALLEN_COUNTY_COURTHOUSE_FIXTURE,
  BROWN_COUNTY_COURTHOUSE_FIXTURE,
  NO_MATCH_FIXTURE,
] as const satisfies ReadonlyArray<GeocoderFixtureAddress>;

/** The resolved entries only. */
export const RESOLVED_GEOCODER_FIXTURES = [
  STATEHOUSE_FIXTURE,
  WEST_OHIO_STREET_FIXTURE,
  ALLEN_COUNTY_COURTHOUSE_FIXTURE,
  BROWN_COUNTY_COURTHOUSE_FIXTURE,
] as const satisfies ReadonlyArray<GeocoderFixtureAddress>;
