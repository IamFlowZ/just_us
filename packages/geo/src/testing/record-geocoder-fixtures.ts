/**
 * Dev-only: re-records `census/fixtures/` from the constant GEOCODER_FIXTURE_ADDRESSES list, then
 * checks each outcome against the list's expectation and that every match carried exactly the three
 * district layers. Takes no argv, so it cannot write a resident's address to disk. Never run by
 * tests or by the CLI.
 *
 *   node --conditions=development --import tsx packages/geo/src/testing/record-geocoder-fixtures.ts
 */
import { createHttpClient, recordingFetch, unwrapOrThrow } from '@just-us/shared';
import { parseAddressInput } from '../address-input.js';
import { geocodeAddress } from '../census/geocoder-client.js';
import type { GeocoderResponse } from '../census/geocoder-response-schema.js';
import { recognizeDistrictLayerKey } from '../districts/district-layers.js';
import { CENSUS_DISTRICT_SEATS } from '../districts/district-seats.js';
import { resolveDistricts } from '../districts/resolve-districts.js';
import {
  GEOCODER_FIXTURE_ADDRESSES,
  type GeocoderFixtureAddress,
} from './geocoder-fixture-addresses.js';
import { GEOCODER_FIXTURE_DIRECTORY } from './geocoder-fixtures.js';

const EXPECTED_DISTRICT_LAYER_COUNT = CENSUS_DISTRICT_SEATS.length;

/** What one recording observed, in the expectation's own shape (public-building data only). */
function describeObserved(response: GeocoderResponse): string {
  const resolution = resolveDistricts(response);
  if (!resolution.ok) {
    const { kind, ...missFields } = resolution.error;
    return JSON.stringify({ outcome: kind, ...missFields });
  }
  const { districts, matchedAddress } = resolution.value;
  return JSON.stringify({
    outcome: 'resolved',
    codes: {
      congressional: districts.congressional,
      usSenate: districts.usSenate,
      stateSenate: districts.stateSenate,
      stateHouse: districts.stateHouse,
    },
    censusGeoids: districts.censusGeoids,
    // Public buildings only (see geocoder-fixture-addresses.ts), so revealing it here is safe.
    matchedAddress: matchedAddress.reveal(),
  });
}

function layerProblems(response: GeocoderResponse): ReadonlyArray<string> {
  return response.addressMatches.flatMap((match, index) => {
    const keys = Object.keys(match.geographies);
    const recognized = keys.filter((key) => recognizeDistrictLayerKey(key) !== null);
    return keys.length === EXPECTED_DISTRICT_LAYER_COUNT &&
      recognized.length === EXPECTED_DISTRICT_LAYER_COUNT
      ? []
      : [`match ${index} has layers ${JSON.stringify(keys)}`];
  });
}

async function recordOne(
  http: ReturnType<typeof createHttpClient>,
  fixture: GeocoderFixtureAddress,
): Promise<ReadonlyArray<string>> {
  const address = unwrapOrThrow(
    parseAddressInput(fixture.input),
    (problem) => new Error(`${fixture.label}: invalid fixture input (${problem.reason})`),
  );
  const response = await geocodeAddress(http, address);
  const observed = describeObserved(response);
  const expected = JSON.stringify(fixture.expected);
  const problems = [
    ...(observed === expected ? [] : [`expected ${expected}`, `observed ${observed}`]),
    ...layerProblems(response),
  ];
  process.stderr.write(`${problems.length === 0 ? 'ok  ' : 'DIFF'} ${fixture.label}\n`);
  return problems.map((problem) => `  ${fixture.label}: ${problem}`);
}

async function recordGeocoderFixtures(): Promise<number> {
  if (process.argv.length > 2) {
    process.stderr.write('record-geocoder-fixtures takes no arguments; edit the constant list.\n');
    return 2;
  }
  const http = createHttpClient({
    fetch: recordingFetch({ directory: GEOCODER_FIXTURE_DIRECTORY }),
  });
  const problems: string[] = [];
  for (const fixture of GEOCODER_FIXTURE_ADDRESSES) {
    problems.push(...(await recordOne(http, fixture)));
  }
  if (problems.length > 0) {
    process.stderr.write(
      `${problems.join('\n')}\nThe recordings differ from GEOCODER_FIXTURE_ADDRESSES. Do not commit ${GEOCODER_FIXTURE_DIRECTORY} until the differences are understood.\n`,
    );
    return 1;
  }
  process.stderr.write(`Recorded ${GEOCODER_FIXTURE_ADDRESSES.length} fixtures.\n`);
  return 0;
}

recordGeocoderFixtures().then(
  (exitCode) => {
    process.exitCode = exitCode;
  },
  (error: unknown) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  },
);
