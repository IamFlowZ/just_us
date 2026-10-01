/**
 * The only test that touches the network: one real request for the Indiana Statehouse (a public
 * building). Opt-in, so `just check` never depends on the Census being up:
 *
 *   LIVE_GEOCODER_TESTS=1 just test packages/geo/src/census/geocoder-client.live.test.ts
 *
 * It is the drift canary: it fails when the Census renames or renumbers a district layer, or stops
 * honouring `layers=54%2C56%2C58` (an ignored `layers` returns the default 11 keys).
 */
import { createHttpClient, unwrapOrThrow } from '@just-us/shared';
import { describe, expect, it } from 'vitest';
import { parseAddressInput } from '../address-input.js';
import { recognizeDistrictLayerKey } from '../districts/district-layers.js';
import { resolveDistricts } from '../districts/resolve-districts.js';
import { STATEHOUSE_FIXTURE } from '../testing/geocoder-fixture-addresses.js';
import { geocodeAddress } from './geocoder-client.js';

/** A test switch, not app config, so it is read here and not added to envSchema. */
const LIVE_GEOCODER_TESTS_ENABLED = process.env['LIVE_GEOCODER_TESTS'] === '1';
/** 10 s per attempt, two attempts, plus backoff: the worst case the client allows. */
const LIVE_TEST_TIMEOUT_MS = 30_000;
const EARLIEST_CONGRESS_NUMBER = 120;
const EARLIEST_MAP_YEAR = 2026;

describe.runIf(LIVE_GEOCODER_TESTS_ENABLED)('the live Census Geocoder (opt-in canary)', () => {
  it(
    'resolves the Statehouse to 7 / 46 / 97 through exactly the three district layers',
    async () => {
      const address = unwrapOrThrow(
        parseAddressInput(STATEHOUSE_FIXTURE.input),
        (problem) => new Error(problem.reason),
      );
      const response = await geocodeAddress(createHttpClient(), address);

      const [match] = response.addressMatches;
      const keys = Object.keys(match?.geographies ?? {});
      expect(keys).toHaveLength(3);
      expect(keys.map((key) => recognizeDistrictLayerKey(key)?.seat).toSorted()).toEqual([
        'congressional',
        'stateHouse',
        'stateSenate',
      ]);

      const resolution = resolveDistricts(response);
      expect(resolution.ok).toBe(true);
      if (resolution.ok) {
        const { districts } = resolution.value;
        expect({
          congressional: districts.congressional,
          usSenate: districts.usSenate,
          stateSenate: districts.stateSenate,
          stateHouse: districts.stateHouse,
        }).toEqual(STATEHOUSE_FIXTURE.expected.codes);
        expect(districts.censusGeoids).toEqual(STATEHOUSE_FIXTURE.expected.censusGeoids);
        expect(districts.mapVintage.congressNumber).toBeGreaterThanOrEqual(
          EARLIEST_CONGRESS_NUMBER,
        );
        expect(districts.mapVintage.stateSenateMapYear).toBeGreaterThanOrEqual(EARLIEST_MAP_YEAR);
        expect(districts.mapVintage.stateHouseMapYear).toBeGreaterThanOrEqual(EARLIEST_MAP_YEAR);
      }
    },
    LIVE_TEST_TIMEOUT_MS,
  );
});
