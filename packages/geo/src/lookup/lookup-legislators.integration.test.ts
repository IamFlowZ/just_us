import { districts, INDIANA_DISTRICT_CYCLE, seedAll, withTransaction } from '@just-us/db';
import { useTestDatabase } from '@just-us/db/testing';
import {
  createHttpClient,
  type HttpClient,
  instantClock,
  replayFetch,
  unwrapOrThrow,
} from '@just-us/shared';
import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { type AddressInput, parseAddressInput } from '../address-input.js';
import type { DistrictCodeSet } from '../districts/district-seats.js';
import { DistrictReferenceError } from '../errors.js';
import { spyOnFetch } from '../testing/fake-fetch.js';
import {
  NO_MATCH_FIXTURE,
  STATEHOUSE_FALLBACK_PATH_FIXTURE,
  STATEHOUSE_FIXTURE,
} from '../testing/geocoder-fixture-addresses.js';
import {
  currentGapFetch,
  GEOCODER_FIXTURE_DIRECTORY,
  loadRecordedGeocoderBody,
} from '../testing/geocoder-fixtures.js';
import {
  findDistrictId,
  insertDistrictInCycle,
  insertStatehouseRoster,
  insertTestLegislator,
  insertTestTerm,
  removeTestTerm,
  rosterMember,
  setDistrictCensusGeoid,
  snapshotAllTables,
} from '../testing/lookup-test-data.js';
import {
  isRosterComplete,
  type LegislatorLookup,
  listCurrentLegislators,
  listRepresentations,
} from './assemble-legislator-lookup.js';
import {
  type AddressLookup,
  lookupLegislatorsForAddress,
  lookupLegislatorsForDistricts,
} from './lookup-legislators.js';

const FIXED_NOW = Date.parse('2026-09-27T15:00:00Z');
const AS_OF_DATE = '2026-09-27';
const STATEHOUSE_CODES: DistrictCodeSet = STATEHOUSE_FIXTURE.expected.codes;

function addressOf(input: string): AddressInput {
  return unwrapOrThrow(parseAddressInput(input), (problem) => new Error(problem.reason));
}

function replayClient(): HttpClient {
  return createHttpClient({
    fetch: replayFetch({ directory: GEOCODER_FIXTURE_DIRECTORY }),
    clock: instantClock(FIXED_NOW),
  });
}

/** The Statehouse as if TIGER Current had no range for it: R1 misses, R2 and R3 replay (M1-14). */
async function statehouseGapClient(): Promise<{
  readonly http: HttpClient;
  readonly callCount: () => number;
}> {
  const spy = spyOnFetch(
    currentGapFetch({
      fetch: replayFetch({ directory: GEOCODER_FIXTURE_DIRECTORY }),
      gapInput: STATEHOUSE_FIXTURE.input,
      noMatchBody: await loadRecordedGeocoderBody(NO_MATCH_FIXTURE.input),
    }),
  );
  return {
    http: createHttpClient({ fetch: spy.fetch, clock: instantClock(FIXED_NOW) }),
    callCount: spy.callCount,
  };
}

async function rejectionOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('expected the promise to reject');
}

function slugsBySeat(lookup: LegislatorLookup): Record<string, ReadonlyArray<string>> {
  return Object.fromEntries(
    listRepresentations(lookup).map((representation) => [
      representation.seat,
      representation.legislators.map((legislator) => legislator.slug),
    ]),
  );
}

describe('legislator lookup (Postgres)', () => {
  const testDatabase = useTestDatabase();

  async function lookupStatehouse(): Promise<AddressLookup> {
    const result = await lookupLegislatorsForAddress(
      { http: replayClient(), db: testDatabase.db, clock: { now: () => FIXED_NOW } },
      addressOf(STATEHOUSE_FIXTURE.input),
    );
    if (!result.ok) {
      throw new Error(`expected a lookup, got ${result.error.kind}`);
    }
    return result.value;
  }

  async function lookupDistricts(asOfDate = AS_OF_DATE): Promise<LegislatorLookup> {
    return lookupLegislatorsForDistricts(testDatabase.db, STATEHOUSE_CODES, { asOfDate });
  }

  describe('on seeded reference data', () => {
    beforeEach(async () => {
      await seedAll(testDatabase.db);
    });

    it('resolves the Statehouse to four districts and their five current legislators (AC 4)', async () => {
      const roster = await insertStatehouseRoster(testDatabase.db);
      const { resolution, legislators } = await lookupStatehouse();

      expect(resolution.districts).toMatchObject(STATEHOUSE_CODES);
      expect(resolution.matchedAddress.reveal()).toBe(STATEHOUSE_FIXTURE.expected.matchedAddress);
      expect(legislators.asOfDate).toBe(AS_OF_DATE);
      expect(legislators.cycle).toBe(INDIANA_DISTRICT_CYCLE);

      const representations = listRepresentations(legislators);
      expect(
        representations.map(({ district }) => [
          district.code,
          district.censusGeoid,
          district.cycle,
        ]),
      ).toEqual([
        ['IN-CD-07', '1807', '2022'],
        ['IN-US-SEN', null, '2022'],
        ['IN-SD-46', '18046', '2022'],
        ['IN-HD-97', '18097', '2022'],
      ]);
      expect(representations.map(({ district }) => [district.level, district.chamber])).toEqual([
        ['federal', 'house'],
        ['federal', 'senate'],
        ['state', 'senate'],
        ['state', 'house'],
      ]);
      expect(representations.map(({ legislators: current }) => current.length)).toEqual([
        1, 2, 1, 1,
      ]);
      expect(isRosterComplete(legislators)).toBe(true);
      expect(slugsBySeat(legislators)).toEqual({
        congressional: ['test-representative-cd-07'],
        usSenate: ['test-senator-class-i', 'test-senator-class-iii'],
        stateSenate: ['test-state-senator-sd-46'],
        stateHouse: ['test-state-representative-hd-97'],
      });
      expect(legislators.representations.congressional.legislators[0]).toEqual({
        legislatorId: rosterMember(roster, 'representative').legislatorId,
        slug: 'test-representative-cd-07',
        displayName: 'Test Representative CD-07',
        party: 'Democratic',
        level: 'federal',
        chamber: 'house',
        termStartOn: '2025-01-03',
        termEndOn: null,
      });
      const districtIds = await Promise.all(
        ['IN-CD-07', 'IN-US-SEN', 'IN-SD-46', 'IN-HD-97'].map((code) =>
          findDistrictId(testDatabase.db, code),
        ),
      );
      expect(representations.map(({ district }) => district.id)).toEqual(districtIds);
    });

    it('resolves a Current miss through the 2020 list to the same four districts and five legislators (M1-14)', async () => {
      await insertStatehouseRoster(testDatabase.db);
      const client = await statehouseGapClient();
      const result = await lookupLegislatorsForAddress(
        { http: client.http, db: testDatabase.db, clock: { now: () => FIXED_NOW } },
        addressOf(STATEHOUSE_FIXTURE.input),
      );
      if (!result.ok) {
        throw new Error(`expected a lookup, got ${result.error.kind}`);
      }
      const { resolution, legislators } = result.value;
      expect(client.callCount()).toBe(3);
      expect(resolution.benchmark).toBe('census2020');
      expect(resolution.matchedAddress.reveal()).toBe(
        STATEHOUSE_FALLBACK_PATH_FIXTURE.expected.matchedAddress,
      );
      // The GEOID cross-check ran against Current-vintage GEOIDs and passed.
      expect(resolution.districts.censusGeoids).toEqual(
        STATEHOUSE_FALLBACK_PATH_FIXTURE.expected.censusGeoids,
      );
      expect(
        listRepresentations(legislators).map(({ district }) => [
          district.code,
          district.censusGeoid,
        ]),
      ).toEqual([
        ['IN-CD-07', '1807'],
        ['IN-US-SEN', null],
        ['IN-SD-46', '18046'],
        ['IN-HD-97', '18097'],
      ]);
      expect(listCurrentLegislators(legislators)).toHaveLength(5);
      expect(isRosterComplete(legislators)).toBe(true);
      expect(legislators).toEqual((await lookupStatehouse()).legislators);
    });

    it('throws geoid-mismatch on the fallback path too: its GEOIDs come from the Current vintage', async () => {
      await insertStatehouseRoster(testDatabase.db);
      await setDistrictCensusGeoid(testDatabase.db, 'IN-HD-97', '18096');
      const client = await statehouseGapClient();
      const error = await rejectionOf(
        lookupLegislatorsForAddress(
          { http: client.http, db: testDatabase.db, clock: { now: () => FIXED_NOW } },
          addressOf(STATEHOUSE_FIXTURE.input),
        ),
      );
      expect(error).toBeInstanceOf(DistrictReferenceError);
      expect(error).toMatchObject({ problem: 'geoid-mismatch', codes: ['IN-HD-97'] });
    });

    it('returns the same lookup from the stored district codes (M2 path)', async () => {
      await insertStatehouseRoster(testDatabase.db);
      const fromAddress = await lookupStatehouse();
      expect(await lookupDistricts()).toEqual(fromAddress.legislators);
    });

    it('prefers the term party over the legislator party', async () => {
      const roster = await insertStatehouseRoster(testDatabase.db, {
        except: ['stateRepresentative'],
      });
      const switcher = await insertTestLegislator(testDatabase.db, {
        slug: 'test-party-switcher',
        displayName: 'Test Party Switcher',
        level: 'state',
        party: 'Republican',
      });
      await insertTestTerm(testDatabase.db, {
        legislatorId: switcher,
        districtId: await findDistrictId(testDatabase.db, 'IN-HD-97'),
        chamber: 'house',
        startOn: '2024-11-06',
        party: 'Independent',
      });
      const lookup = await lookupDistricts();
      expect(lookup.representations.stateHouse.legislators[0]?.party).toBe('Independent');
      expect(lookup.representations.congressional.legislators[0]?.legislatorId).toBe(
        rosterMember(roster, 'representative').legislatorId,
      );
    });

    it('reads end_on as the inclusive last day in office', async () => {
      await insertStatehouseRoster(testDatabase.db, { except: ['stateRepresentative'] });
      const houseDistrictId = await findDistrictId(testDatabase.db, 'IN-HD-97');
      const otherDistrictId = await findDistrictId(testDatabase.db, 'IN-HD-96');
      const futureCycleDistrictId = await insertDistrictInCycle(
        testDatabase.db,
        'IN-HD-97',
        '2032',
      );
      const termFor = async (
        slug: string,
        districtId: string,
        startOn: string,
        endOn: string | null,
      ): Promise<void> => {
        const legislatorId = await insertTestLegislator(testDatabase.db, {
          slug,
          displayName: slug,
          level: 'state',
        });
        await insertTestTerm(testDatabase.db, {
          legislatorId,
          districtId,
          chamber: 'house',
          startOn,
          endOn,
        });
      };
      await termFor('ended-yesterday', houseDistrictId, '2024-11-06', '2026-09-26');
      await termFor('starts-tomorrow', houseDistrictId, '2026-09-28', null);
      await termFor('ends-today', houseDistrictId, '2024-11-06', '2026-09-27');
      await termFor('starts-today', houseDistrictId, '2026-09-27', null);
      await termFor('open-ended', houseDistrictId, '2020-11-04', null);
      await termFor('other-district', otherDistrictId, '2024-11-06', null);
      await termFor('future-map', futureCycleDistrictId, '2024-11-06', null);

      const current = (await lookupDistricts()).representations.stateHouse.legislators;
      expect(current.map((legislator) => legislator.slug)).toEqual([
        'starts-today',
        'ends-today',
        'open-ended',
      ]);
      expect(current.find((legislator) => legislator.slug === 'ends-today')?.termEndOn).toBe(
        '2026-09-27',
      );
      const nextDay = (await lookupDistricts('2026-09-28')).representations.stateHouse.legislators;
      expect(nextDay.map((legislator) => legislator.slug)).toEqual([
        'starts-tomorrow',
        'starts-today',
        'open-ended',
      ]);
    });

    it('reports a vacancy as an empty seat and an incomplete roster (never hidden)', async () => {
      await insertStatehouseRoster(testDatabase.db, { except: ['stateRepresentative'] });
      const lookup = await lookupDistricts();
      expect(lookup.representations.stateHouse.legislators).toEqual([]);
      expect(lookup.representations.stateHouse.district.code).toBe('IN-HD-97');
      expect(isRosterComplete(lookup)).toBe(false);
      expect(listCurrentLegislators(lookup)).toHaveLength(4);
    });

    it('reports overlapping terms as every term, newest start first, and an incomplete roster', async () => {
      await insertStatehouseRoster(testDatabase.db);
      const successor = await insertTestLegislator(testDatabase.db, {
        slug: 'test-successor-hd-97',
        displayName: 'Test Successor HD-97',
        level: 'state',
      });
      await insertTestTerm(testDatabase.db, {
        legislatorId: successor,
        districtId: await findDistrictId(testDatabase.db, 'IN-HD-97'),
        chamber: 'house',
        startOn: '2026-09-01',
      });
      const lookup = await lookupDistricts();
      expect(
        lookup.representations.stateHouse.legislators.map((legislator) => legislator.slug),
      ).toEqual(['test-successor-hd-97', 'test-state-representative-hd-97']);
      expect(isRosterComplete(lookup)).toBe(false);
    });

    it('ignores a removed term, so a source correction neither lingers nor overfills the seat', async () => {
      const roster = await insertStatehouseRoster(testDatabase.db);
      const correctedAway = await insertTestLegislator(testDatabase.db, {
        slug: 'test-corrected-away',
        displayName: 'Test Corrected Away',
        level: 'state',
      });
      const wrongTerm = await insertTestTerm(testDatabase.db, {
        legislatorId: correctedAway,
        districtId: await findDistrictId(testDatabase.db, 'IN-HD-97'),
        chamber: 'house',
        startOn: '2026-01-01',
      });
      expect(isRosterComplete(await lookupDistricts())).toBe(false);

      await removeTestTerm(testDatabase.db, wrongTerm);
      const lookup = await lookupDistricts();
      expect(
        lookup.representations.stateHouse.legislators.map((legislator) => legislator.slug),
      ).toEqual(['test-state-representative-hd-97']);
      expect(isRosterComplete(lookup)).toBe(true);

      await removeTestTerm(testDatabase.db, rosterMember(roster, 'juniorSenator').termId);
      const afterRemoval = await lookupDistricts();
      expect(
        afterRemoval.representations.usSenate.legislators.map((legislator) => legislator.slug),
      ).toEqual(['test-senator-class-iii']);
      expect(isRosterComplete(afterRemoval)).toBe(false);
    });

    it('does not filter on legislators.is_active: current means "via terms"', async () => {
      await insertStatehouseRoster(testDatabase.db, { except: ['stateRepresentative'] });
      const inactive = await insertTestLegislator(testDatabase.db, {
        slug: 'test-flagged-inactive',
        displayName: 'Test Flagged Inactive',
        level: 'state',
        isActive: false,
      });
      await insertTestTerm(testDatabase.db, {
        legislatorId: inactive,
        districtId: await findDistrictId(testDatabase.db, 'IN-HD-97'),
        chamber: 'house',
        startOn: '2024-11-06',
      });
      const lookup = await lookupDistricts();
      expect(
        lookup.representations.stateHouse.legislators.map((legislator) => legislator.slug),
      ).toEqual(['test-flagged-inactive']);
    });

    it('throws wrong-kind when a code sits in the wrong seat', async () => {
      const error = await rejectionOf(
        lookupLegislatorsForDistricts(
          testDatabase.db,
          { ...STATEHOUSE_CODES, congressional: 'IN-SD-46' },
          { asOfDate: AS_OF_DATE },
        ),
      );
      expect(error).toBeInstanceOf(DistrictReferenceError);
      expect(error).toMatchObject({ problem: 'wrong-kind', codes: ['IN-SD-46'], cycle: '2022' });
      expect(error instanceof Error ? error.message : '').toBe(
        'IN-SD-46 was passed as the congressional district but is a state senate district.',
      );
    });

    it('throws not-found listing every code the cycle lacks', async () => {
      const error = await rejectionOf(
        lookupLegislatorsForDistricts(
          testDatabase.db,
          { ...STATEHOUSE_CODES, stateSenate: 'IN-SD-51', stateHouse: 'IN-HD-101' },
          { asOfDate: AS_OF_DATE },
        ),
      );
      expect(error).toMatchObject({ problem: 'not-found', codes: ['IN-SD-51', 'IN-HD-101'] });
      const otherCycle = await rejectionOf(
        lookupLegislatorsForDistricts(testDatabase.db, STATEHOUSE_CODES, {
          asOfDate: AS_OF_DATE,
          cycle: '2032',
        }),
      );
      expect(otherCycle).toMatchObject({
        problem: 'not-found',
        codes: ['IN-CD-07', 'IN-US-SEN', 'IN-SD-46', 'IN-HD-97'],
        cycle: '2032',
      });
    });

    it('throws geoid-mismatch when the seed disagrees with the Census', async () => {
      await insertStatehouseRoster(testDatabase.db);
      await setDistrictCensusGeoid(testDatabase.db, 'IN-CD-07', '1808');
      const error = await rejectionOf(lookupStatehouse());
      expect(error).toBeInstanceOf(DistrictReferenceError);
      expect(error).toMatchObject({ problem: 'geoid-mismatch', codes: ['IN-CD-07'] });
      expect(error instanceof Error ? error.message : '').toMatch(
        /^districts\.census_geoid for IN-CD-07 \(cycle 2022\) is 1808 but the Census returned 1807\./,
      );
      // The stored-districts path has no Census GEOIDs to compare, so it still answers.
      expect(isRosterComplete(await lookupDistricts())).toBe(true);
    });

    it('rejects a malformed asOfDate before touching the database', async () => {
      await expect(lookupDistricts('2026-02-30')).rejects.toThrow(RangeError);
    });

    it('writes nothing: every table is identical before and after both entry points (AC 3)', async () => {
      await insertStatehouseRoster(testDatabase.db);
      const before = await snapshotAllTables(testDatabase.db);
      expect(before.length).toBeGreaterThan(10);

      await lookupStatehouse();
      await lookupDistricts();
      const noMatch = await lookupLegislatorsForAddress(
        { http: replayClient(), db: testDatabase.db, clock: { now: () => FIXED_NOW } },
        addressOf(NO_MATCH_FIXTURE.input),
      );
      expect(noMatch.ok).toBe(false);
      const fallback = await lookupLegislatorsForAddress(
        {
          http: (await statehouseGapClient()).http,
          db: testDatabase.db,
          clock: { now: () => FIXED_NOW },
        },
        addressOf(STATEHOUSE_FIXTURE.input),
      );
      expect(fallback.ok && fallback.value.resolution.benchmark).toBe('census2020');

      expect(await snapshotAllTables(testDatabase.db)).toEqual(before);
    });

    it('runs entirely inside a read-only transaction: it only ever reads', async () => {
      await insertStatehouseRoster(testDatabase.db);
      const lookups = await withTransaction(
        testDatabase.db,
        async (transaction) => {
          const address = await lookupLegislatorsForAddress(
            { http: replayClient(), db: transaction, clock: { now: () => FIXED_NOW } },
            addressOf(STATEHOUSE_FIXTURE.input),
          );
          const stored = await lookupLegislatorsForDistricts(transaction, STATEHOUSE_CODES, {
            asOfDate: AS_OF_DATE,
          });
          return { address, stored };
        },
        { accessMode: 'read only' },
      );
      expect(lookups.address.ok).toBe(true);
      expect(isRosterComplete(lookups.stored)).toBe(true);
    });
  });

  describe('on an unseeded database', () => {
    it('throws not-found listing all four codes, from either entry point', async () => {
      const stored = await rejectionOf(
        lookupLegislatorsForDistricts(testDatabase.db, STATEHOUSE_CODES, { asOfDate: AS_OF_DATE }),
      );
      expect(stored).toBeInstanceOf(DistrictReferenceError);
      expect(stored).toMatchObject({
        problem: 'not-found',
        codes: ['IN-CD-07', 'IN-US-SEN', 'IN-SD-46', 'IN-HD-97'],
        cycle: '2022',
      });
      expect(stored instanceof Error ? stored.message : '').toContain('just db-seed');

      const fromAddress = await rejectionOf(lookupStatehouse());
      expect(fromAddress).toMatchObject({ problem: 'not-found' });
      expect(
        await testDatabase.db.select().from(districts).where(eq(districts.code, 'IN-CD-07')),
      ).toEqual([]);
    });
  });
});
