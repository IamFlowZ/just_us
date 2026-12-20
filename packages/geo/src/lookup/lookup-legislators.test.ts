import {
  createHttpClient,
  HttpRetryExhaustedError,
  instantClock,
  replayFetch,
  unwrapOrThrow,
} from '@just-us/shared';
import { describe, expect, it } from 'vitest';
import { type AddressInput, parseAddressInput } from '../address-input.js';
import { CensusGeographyContractError } from '../errors.js';
import { respondJson, respondText, scriptedFetch, spyOnFetch } from '../testing/fake-fetch.js';
import { NO_MATCH_FIXTURE, STATEHOUSE_FIXTURE } from '../testing/geocoder-fixture-addresses.js';
import {
  GEOCODER_FIXTURE_DIRECTORY,
  loadRecordedGeocoderBody,
  withCongressionalOrdinal,
  withoutLayer,
} from '../testing/geocoder-fixtures.js';
import { untouchableDatabase } from '../testing/untouchable-database.js';
import {
  lookupLegislatorsForAddress,
  lookupLegislatorsForDistricts,
} from './lookup-legislators.js';

const FIXED_NOW = Date.parse('2026-09-27T15:00:00Z');
const clock = { now: () => FIXED_NOW };

function addressOf(input: string): AddressInput {
  return unwrapOrThrow(parseAddressInput(input), (problem) => new Error(problem.reason));
}

function clientServing(body: unknown) {
  return createHttpClient({
    fetch: scriptedFetch([respondJson(body)]).fetch,
    clock: instantClock(FIXED_NOW),
  });
}

describe('lookupLegislatorsForAddress without a database', () => {
  it('never calls a database function on a miss, and calls it once the address resolves', async () => {
    let calls = 0;
    const database = async () => {
      calls += 1;
      return untouchableDatabase();
    };
    const http = createHttpClient({
      fetch: replayFetch({ directory: GEOCODER_FIXTURE_DIRECTORY }),
      clock: instantClock(FIXED_NOW),
    });
    const miss = await lookupLegislatorsForAddress(
      { http, db: database, clock },
      addressOf(NO_MATCH_FIXTURE.input),
    );
    expect(miss.ok).toBe(false);
    expect(calls).toBe(0);
    await expect(
      lookupLegislatorsForAddress(
        { http, db: database, clock },
        addressOf(STATEHOUSE_FIXTURE.input),
      ),
    ).rejects.toThrow('The database was touched');
    expect(calls).toBe(1);
  });

  it('returns a no-match over both address lists, in two requests, before any database access', async () => {
    const spy = spyOnFetch(replayFetch({ directory: GEOCODER_FIXTURE_DIRECTORY }));
    const http = createHttpClient({ fetch: spy.fetch, clock: instantClock(FIXED_NOW) });
    const result = await lookupLegislatorsForAddress(
      { http, db: untouchableDatabase(), clock },
      addressOf(NO_MATCH_FIXTURE.input),
    );
    expect(result).toEqual({
      ok: false,
      error: { kind: 'no-match', benchmarksTried: ['current', 'census2020'] },
    });
    expect(spy.callCount()).toBe(2);
  });

  it('returns a layer-missing miss before any database access', async () => {
    const body = withoutLayer(
      await loadRecordedGeocoderBody(STATEHOUSE_FIXTURE.input),
      'stateHouse',
    );
    const result = await lookupLegislatorsForAddress(
      { http: clientServing(body), db: untouchableDatabase(), clock },
      addressOf(STATEHOUSE_FIXTURE.input),
    );
    expect(result).toMatchObject({
      ok: false,
      error: { kind: 'layer-missing', seat: 'stateHouse' },
    });
  });

  it('throws a contract violation before any database access', async () => {
    const body = withCongressionalOrdinal(
      await loadRecordedGeocoderBody(STATEHOUSE_FIXTURE.input),
      121,
      '120',
    );
    await expect(
      lookupLegislatorsForAddress(
        { http: clientServing(body), db: untouchableDatabase(), clock },
        addressOf(STATEHOUSE_FIXTURE.input),
      ),
    ).rejects.toBeInstanceOf(CensusGeographyContractError);
  });

  it('lets a geocoder outage through unchanged, before any database access', async () => {
    const http = createHttpClient({
      fetch: scriptedFetch([
        respondText('Service Unavailable', 503, 'text/plain'),
        respondText('Service Unavailable', 503, 'text/plain'),
      ]).fetch,
      clock: instantClock(FIXED_NOW),
    });
    await expect(
      lookupLegislatorsForAddress(
        { http, db: untouchableDatabase(), clock },
        addressOf(STATEHOUSE_FIXTURE.input),
      ),
    ).rejects.toBeInstanceOf(HttpRetryExhaustedError);
  });
});

describe('lookupLegislatorsForDistricts argument checks', () => {
  it.each(['2026-02-30', '09/27/2026', ''])(
    'rejects asOfDate %j before any database access',
    async (asOfDate) => {
      await expect(
        lookupLegislatorsForDistricts(untouchableDatabase(), STATEHOUSE_FIXTURE.expected.codes, {
          asOfDate,
        }),
      ).rejects.toThrow(RangeError);
    },
  );
});
