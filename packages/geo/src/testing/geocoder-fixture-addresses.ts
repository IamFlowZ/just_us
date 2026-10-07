/**
 * The only inputs that ever enter `census/fixtures/`: public buildings, plus one invented address
 * that does not exist. Tests and the recorder share this list, and the recorder takes no argv, so a
 * resident's address cannot reach the fixtures directory. Expected outcomes were verified live when
 * the fixtures were recorded (2026-09-27; the Census2020 and coordinates exchanges 2026-10-03).
 */
import type { GeocoderBenchmark } from '../census/geocoder-constants.js';
import type { CensusDistrictSeat, DistrictCodeSet } from '../districts/district-seats.js';

/** The Census GEOID of each resolved district, as a fixture expects it. */
type ExpectedCensusGeoids = { readonly [Seat in CensusDistrictSeat]: string };

/**
 * What the recorded exchanges must resolve to through the benchmark cascade. Key order matters: the
 * recorder compares JSON text.
 */
export type GeocoderFixtureExpectation =
  | {
      readonly outcome: 'resolved';
      /** 'current' for the four buildings: Current matches them, so the cascade stops there. */
      readonly benchmark: GeocoderBenchmark;
      readonly codes: DistrictCodeSet;
      readonly censusGeoids: ExpectedCensusGeoids;
      /** The Census's normalized echo; public-building addresses only. */
      readonly matchedAddress: string;
    }
  | {
      readonly outcome: 'no-match';
      readonly benchmarksTried: ReadonlyArray<GeocoderBenchmark>;
    };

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
    benchmark: 'current',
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
    benchmark: 'current',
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
    benchmark: 'current',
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
    benchmark: 'current',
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

/**
 * Invented: no such street exists, so the Census answers 200 with no matches, in the current and in
 * the 2020 Census address lists alike.
 */
export const NO_MATCH_FIXTURE = {
  label: 'invented no-match address',
  input: '1 Nonexistent Fixture Way, Indianapolis, IN 46204',
  expected: { outcome: 'no-match', benchmarksTried: ['current', 'census2020'] },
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

/**
 * A public building recorded along the fallback path, Census2020 location then Current districts at
 * its point, although Current matches it. This is how the fallback is exercised with real recordings
 * when no public building with a Current gap is known (M1-14 design F8).
 */
export interface FallbackPathFixture {
  /** Log-safe name of the place, used in test titles and recorder output. */
  readonly label: string;
  /** Exactly what is passed to parseAddressInput; the locations fixture name hashes its URL. */
  readonly input: string;
  readonly expected: {
    /** The Census2020 normalization. */
    readonly matchedAddress: string;
    readonly codes: DistrictCodeSet;
    readonly censusGeoids: ExpectedCensusGeoids;
  };
}

/** The Indiana Statehouse, located in the 2020 Census address list, districts from the Current maps. */
export const STATEHOUSE_FALLBACK_PATH_FIXTURE = {
  label: 'Indiana Statehouse via the 2020 Census address list',
  input: STATEHOUSE_FIXTURE.input,
  expected: {
    matchedAddress: '200 W WASHINGTON ST, INDIANAPOLIS, IN, 46204',
    codes: STATEHOUSE_FIXTURE.expected.codes,
    censusGeoids: STATEHOUSE_FIXTURE.expected.censusGeoids,
  },
} as const satisfies FallbackPathFixture;

/** Every fallback-path recording, in recording order. One building is enough (design §8.2). */
export const FALLBACK_PATH_FIXTURES = [
  STATEHOUSE_FALLBACK_PATH_FIXTURE,
] as const satisfies ReadonlyArray<FallbackPathFixture>;
