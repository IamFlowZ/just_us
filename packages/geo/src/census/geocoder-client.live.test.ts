/**
 * The only tests that touch the network: real requests for the Indiana Statehouse (a public
 * building), four in all. Opt-in, so `just check` never depends on the Census being up:
 *
 *   LIVE_GEOCODER_TESTS=1 just test packages/geo/src/census/geocoder-client.live.test.ts
 *
 * They are the drift canary: they fail when the Census renames or renumbers a district layer, stops
 * honouring `layers=54%2C56%2C58` (an ignored `layers` returns the default 11 keys), retires the
 * Public_AR_Census2020 benchmark (HTTP 400), or changes either fallback endpoint's envelope.
 */
import { createHttpClient, type FetchFunction, unwrapOrThrow } from '@just-us/shared';
import { describe, expect, it } from 'vitest';
import { parseAddressInput } from '../address-input.js';
import { recognizeDistrictLayerKey } from '../districts/district-layers.js';
import { resolveDistricts, resolveDistrictsAtPoint } from '../districts/resolve-districts.js';
import { resolveDistrictsForAddress } from '../lookup/resolve-districts-for-address.js';
import { spyOnFetch } from '../testing/fake-fetch.js';
import {
  STATEHOUSE_FALLBACK_PATH_FIXTURE,
  STATEHOUSE_FIXTURE,
} from '../testing/geocoder-fixture-addresses.js';
import {
  buildGeocoderUrl,
  geocodeAddress,
  locateAddress,
  lookUpDistrictGeographiesAtPoint,
} from './geocoder-client.js';

/** A test switch, not app config, so it is read here and not added to envSchema. */
const LIVE_GEOCODER_TESTS_ENABLED = process.env['LIVE_GEOCODER_TESTS'] === '1';
/** 10 s per attempt, two attempts, plus backoff, per request: the worst case the client allows. */
const LIVE_TEST_TIMEOUT_MS = 30_000;
const LIVE_FALLBACK_TEST_TIMEOUT_MS = 60_000;
const EARLIEST_CONGRESS_NUMBER = 120;
const EARLIEST_MAP_YEAR = 2026;

const realFetch: FetchFunction = (url, init) => globalThis.fetch(url, init);

function statehouseAddress() {
  return unwrapOrThrow(
    parseAddressInput(STATEHOUSE_FIXTURE.input),
    (problem) => new Error(problem.reason),
  );
}

function sortedSeatsOf(keys: ReadonlyArray<string>): ReadonlyArray<string | undefined> {
  return keys.map((key) => recognizeDistrictLayerKey(key)?.seat).toSorted();
}

describe.runIf(LIVE_GEOCODER_TESTS_ENABLED)('the live Census Geocoder (opt-in canary)', () => {
  it(
    'resolves the Statehouse to 7 / 46 / 97 through exactly the three district layers, tagged current',
    async () => {
      const response = await geocodeAddress(createHttpClient(), statehouseAddress());

      const [match] = response.addressMatches;
      const keys = Object.keys(match?.geographies ?? {});
      expect(keys).toHaveLength(3);
      expect(sortedSeatsOf(keys)).toEqual(['congressional', 'stateHouse', 'stateSenate']);

      const resolution = resolveDistricts(response);
      expect(resolution.ok).toBe(true);
      if (resolution.ok) {
        const { districts, benchmark } = resolution.value;
        expect(benchmark).toBe('current');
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

  it(
    'does not run the cascade on a Current hit: one request, the Current one',
    async () => {
      const spy = spyOnFetch(realFetch);
      const address = statehouseAddress();
      const outcome = await resolveDistrictsForAddress(
        createHttpClient({ fetch: spy.fetch }),
        address,
      );
      expect(spy.requestedUrls()).toEqual([buildGeocoderUrl(address).href]);
      expect(outcome.ok && outcome.value.benchmark).toBe('current');
    },
    LIVE_TEST_TIMEOUT_MS,
  );

  it(
    'locates the Statehouse in the 2020 Census list and reads its Current districts at that point',
    async () => {
      const http = createHttpClient();
      const located = await locateAddress(http, statehouseAddress(), 'census2020');
      expect(located.addressMatches).toHaveLength(1);
      const [location] = located.addressMatches;
      if (location === undefined) {
        throw new Error('expected one 2020 match for the Statehouse');
      }
      expect(location.matchedAddress.reveal()).toBe(
        STATEHOUSE_FALLBACK_PATH_FIXTURE.expected.matchedAddress,
      );

      const atPoint = await lookUpDistrictGeographiesAtPoint(http, location.point);
      const keys = Object.keys(atPoint.geographies);
      expect(keys).toHaveLength(3);
      expect(sortedSeatsOf(keys)).toEqual(['congressional', 'stateHouse', 'stateSenate']);

      const resolution = resolveDistrictsAtPoint(atPoint, {
        matchedAddress: location.matchedAddress,
        benchmark: 'census2020',
      });
      expect(resolution.ok).toBe(true);
      if (resolution.ok) {
        const { districts, benchmark } = resolution.value;
        expect(benchmark).toBe('census2020');
        expect({
          congressional: districts.congressional,
          usSenate: districts.usSenate,
          stateSenate: districts.stateSenate,
          stateHouse: districts.stateHouse,
        }).toEqual(STATEHOUSE_FALLBACK_PATH_FIXTURE.expected.codes);
        expect(districts.censusGeoids).toEqual(
          STATEHOUSE_FALLBACK_PATH_FIXTURE.expected.censusGeoids,
        );
      }
    },
    LIVE_FALLBACK_TEST_TIMEOUT_MS,
  );
});
