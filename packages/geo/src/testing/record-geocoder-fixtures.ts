/**
 * Dev-only: re-records the geocoder fixtures from the constant lists into a temporary directory,
 * checks each outcome against the list's expectation and that every geographies answer carried
 * exactly the three district layers, and only then copies the recordings over `census/fixtures/`
 * (M1-11). A failed check leaves `census/fixtures/` untouched and keeps the temporary directory for
 * inspection (the decision is `planFixtureCommit`). Takes no argv, so it cannot write a resident's
 * address to disk. Never run by tests or by the CLI.
 *
 *   node --conditions=development --import tsx packages/geo/src/testing/record-geocoder-fixtures.ts
 *
 * 1. GEOCODER_FIXTURE_ADDRESSES go through the benchmark cascade exactly as a lookup does. The four
 *    buildings stop at Current (one request each); the invented address records its Current and
 *    Census2020 no-matches (two requests).
 * 2. FALLBACK_PATH_FIXTURES record the fallback path directly: the Census2020 location, then the
 *    Current districts at its point (two requests each).
 * Eight requests in all, under the Census host policy (2 req/s).
 */
import { cp, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  assertNever,
  createHttpClient,
  type HttpClient,
  type Result,
  recordingFetch,
  replayFetch,
} from '@just-us/shared';
import {
  geocodeAddress,
  locateAddress,
  lookUpDistrictGeographiesAtPoint,
} from '../census/geocoder-client.js';
import type { Geographies } from '../census/geocoder-response-schema.js';
import { FALLBACK_BENCHMARK, planAfterFallbackLocation } from '../districts/benchmark-cascade.js';
import { recognizeDistrictLayerKey } from '../districts/district-layers.js';
import { CENSUS_DISTRICT_SEATS } from '../districts/district-seats.js';
import {
  type DistrictResolution,
  type ResolutionMiss,
  resolveDistrictsAtPoint,
} from '../districts/resolve-districts.js';
import { resolveDistrictsForAddress } from '../lookup/resolve-districts-for-address.js';
import { planFixtureCommit } from './fixture-commit-plan.js';
import {
  FALLBACK_PATH_FIXTURES,
  type FallbackPathFixture,
  GEOCODER_FIXTURE_ADDRESSES,
  type GeocoderFixtureAddress,
} from './geocoder-fixture-addresses.js';
import { fixtureAddressInput, GEOCODER_FIXTURE_DIRECTORY } from './geocoder-fixtures.js';

/** The prefix of the temporary directory the fixtures are recorded and checked in. */
const TEMPORARY_DIRECTORY_PREFIX = 'just-us-geocoder-fixtures-';

const EXPECTED_DISTRICT_LAYER_COUNT = CENSUS_DISTRICT_SEATS.length;

/** A miss in the expectation's own shape. */
function describeMiss(miss: ResolutionMiss): string {
  const { kind, ...missFields } = miss;
  return JSON.stringify({ outcome: kind, ...missFields });
}

/** The four codes of a resolution, without the GEOIDs and map vintage. */
function codesOf(resolution: DistrictResolution): Readonly<Record<string, string>> {
  const { congressional, usSenate, stateSenate, stateHouse } = resolution.districts;
  return { congressional, usSenate, stateSenate, stateHouse };
}

/** What one cascade recording observed, in GeocoderFixtureExpectation's shape and key order. */
function describeCascadeOutcome(outcome: Result<DistrictResolution, ResolutionMiss>): string {
  if (!outcome.ok) {
    return describeMiss(outcome.error);
  }
  const resolution = outcome.value;
  return JSON.stringify({
    outcome: 'resolved',
    benchmark: resolution.benchmark,
    codes: codesOf(resolution),
    censusGeoids: resolution.districts.censusGeoids,
    // Public buildings only (see geocoder-fixture-addresses.ts), so revealing it here is safe.
    matchedAddress: resolution.matchedAddress.reveal(),
  });
}

/** What one fallback-path recording observed, in FallbackPathFixture['expected']'s shape and order. */
function describeFallbackOutcome(outcome: Result<DistrictResolution, ResolutionMiss>): string {
  if (!outcome.ok) {
    return describeMiss(outcome.error);
  }
  const resolution = outcome.value;
  return JSON.stringify({
    // Public buildings only, so revealing it here is safe.
    matchedAddress: resolution.matchedAddress.reveal(),
    codes: codesOf(resolution),
    censusGeoids: resolution.districts.censusGeoids,
  });
}

/** One geographies answer must hold exactly the three district layers, all recognized. */
function layerProblems(source: string, geographies: Geographies): ReadonlyArray<string> {
  const keys = Object.keys(geographies);
  const recognized = keys.filter((key) => recognizeDistrictLayerKey(key) !== null);
  return keys.length === EXPECTED_DISTRICT_LAYER_COUNT &&
    recognized.length === EXPECTED_DISTRICT_LAYER_COUNT
    ? []
    : [`${source} has layers ${JSON.stringify(keys)}`];
}

function comparison(expected: string, observed: string): ReadonlyArray<string> {
  return observed === expected ? [] : [`expected ${expected}`, `observed ${observed}`];
}

function report(label: string, problems: ReadonlyArray<string>): ReadonlyArray<string> {
  process.stderr.write(`${problems.length === 0 ? 'ok  ' : 'DIFF'} ${label}\n`);
  return problems.map((problem) => `  ${label}: ${problem}`);
}

/**
 * Records one address through the cascade, then reads its just-recorded Current answer back from
 * disk (no network) to check the layers of every match.
 */
async function recordAddressFixture(
  http: HttpClient,
  replay: HttpClient,
  fixture: GeocoderFixtureAddress,
): Promise<ReadonlyArray<string>> {
  const address = fixtureAddressInput(fixture.input);
  const outcome = await resolveDistrictsForAddress(http, address);
  const recordedCurrent = await geocodeAddress(replay, address);
  return report(fixture.label, [
    ...comparison(JSON.stringify(fixture.expected), describeCascadeOutcome(outcome)),
    ...recordedCurrent.addressMatches.flatMap((match, index) =>
      layerProblems(`Current match ${index}`, match.geographies),
    ),
  ]);
}

/** Records the fallback path for one public building: Census2020 location, then districts at its point. */
async function recordFallbackPathFixture(
  http: HttpClient,
  fixture: FallbackPathFixture,
): Promise<ReadonlyArray<string>> {
  const address = fixtureAddressInput(fixture.input);
  const plan = planAfterFallbackLocation(await locateAddress(http, address, FALLBACK_BENCHMARK));
  if (plan.next === 'finish') {
    return report(fixture.label, [
      `expected one ${FALLBACK_BENCHMARK} match`,
      `observed ${plan.outcome.ok ? 'a resolution' : describeMiss(plan.outcome.error)}`,
    ]);
  }
  const atPoint = await lookUpDistrictGeographiesAtPoint(http, plan.location.point);
  const outcome = resolveDistrictsAtPoint(atPoint, {
    matchedAddress: plan.location.matchedAddress,
    benchmark: plan.benchmark,
  });
  const benchmarkProblems =
    outcome.ok && outcome.value.benchmark !== FALLBACK_BENCHMARK
      ? [`resolved under ${outcome.value.benchmark}, not ${FALLBACK_BENCHMARK}`]
      : [];
  return report(fixture.label, [
    ...comparison(JSON.stringify(fixture.expected), describeFallbackOutcome(outcome)),
    ...benchmarkProblems,
    ...layerProblems('the coordinates answer', atPoint.geographies),
  ]);
}

async function recordGeocoderFixtures(): Promise<number> {
  if (process.argv.length > 2) {
    process.stderr.write('record-geocoder-fixtures takes no arguments; edit the constant lists.\n');
    return 2;
  }
  const temporaryDirectory = await mkdtemp(join(tmpdir(), TEMPORARY_DIRECTORY_PREFIX));
  let committed = false;
  try {
    const http = createHttpClient({ fetch: recordingFetch({ directory: temporaryDirectory }) });
    const replay = createHttpClient({ fetch: replayFetch({ directory: temporaryDirectory }) });
    const problems: string[] = [];
    for (const fixture of GEOCODER_FIXTURE_ADDRESSES) {
      problems.push(...(await recordAddressFixture(http, replay, fixture)));
    }
    for (const fixture of FALLBACK_PATH_FIXTURES) {
      problems.push(...(await recordFallbackPathFixture(http, fixture)));
    }
    const plan = planFixtureCommit(problems, temporaryDirectory);
    switch (plan.action) {
      case 'keep-temp':
        process.stderr.write(plan.message);
        return 1;
      case 'copy':
        // Same file names as recording in place did: each recording overwrites its namesake.
        await cp(temporaryDirectory, GEOCODER_FIXTURE_DIRECTORY, { recursive: true });
        committed = true;
        process.stderr.write(
          `Recorded ${GEOCODER_FIXTURE_ADDRESSES.length} addresses and ${FALLBACK_PATH_FIXTURES.length} fallback path into ${GEOCODER_FIXTURE_DIRECTORY}.\n`,
        );
        return 0;
      default:
        return assertNever(plan, 'Unhandled fixture commit plan');
    }
  } finally {
    // Only after a successful copy: a failed or interrupted run keeps its recordings to inspect.
    if (committed) {
      await rm(temporaryDirectory, { recursive: true, force: true });
    }
  }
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
