/**
 * Acceptance tests (Postgres) for the legislator lookup, derived from the card's AC4 ("Resolution
 * returns exactly four districts rows ... and lookup returns their current legislators via terms"),
 * design §3.6/§4.1 step 4.7-4.8, and the addendum (soft deletes: notRemoved on every removable table
 * in the join path). Also covers the attack list's "end_on boundaries" and the "no-write" item
 * ("the implementer says a digest-based test exists; add an independent one" -- this file uses a
 * real Postgres READ ONLY transaction instead of a before/after snapshot). Independent of the
 * implementer's own lookup-legislators.integration.test.ts.
 */
import {
  type DatabaseExecutor,
  INDIANA_DISTRICT_CYCLE,
  seedAll,
  terms,
  upsertByNaturalKey,
  withTransaction,
} from '@just-us/db';
import { useTestDatabase } from '@just-us/db/testing';
import { createHttpClient, instantClock, replayFetch, unwrapOrThrow } from '@just-us/shared';
import { sql } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { parseAddressInput } from '../address-input.js';
import { DistrictReferenceError } from '../errors.js';
import { STATEHOUSE_FIXTURE } from '../testing/geocoder-fixture-addresses.js';
import { GEOCODER_FIXTURE_DIRECTORY } from '../testing/geocoder-fixtures.js';
import {
  findDistrictId,
  insertStatehouseRoster,
  insertTestLegislator,
  insertTestTerm,
  removeTestTerm,
} from '../testing/lookup-test-data.js';
import { isRosterComplete, listRepresentations } from './assemble-legislator-lookup.js';
import { findCurrentLegislators } from './find-current-legislators.js';
import { assertCensusGeoidsMatch, findDistrictsByCodes } from './find-districts.js';
import {
  lookupLegislatorsForAddress,
  lookupLegislatorsForDistricts,
} from './lookup-legislators.js';

const FIXED_NOW = Date.parse('2026-09-27T15:00:00Z');
const ASOF_DATE = '2026-09-27';
const STATEHOUSE_CODES = {
  congressional: 'IN-CD-07',
  usSenate: 'IN-US-SEN',
  stateSenate: 'IN-SD-46',
  stateHouse: 'IN-HD-97',
} as const;

function addressOf(input: string) {
  return unwrapOrThrow(parseAddressInput(input), (problem) => new Error(problem.reason));
}

function httpOverStatehouseFixtures() {
  return createHttpClient({
    fetch: replayFetch({ directory: GEOCODER_FIXTURE_DIRECTORY }),
    clock: instantClock(FIXED_NOW),
  });
}

/** Restores a removed term the way an upsert loader would (design: restoration is the upsert
 * loaders' job, never a direct write to removed_at). Natural key: (legislatorId, districtId, startOn). */
async function restoreTestTerm(
  db: DatabaseExecutor,
  input: {
    readonly legislatorId: string;
    readonly districtId: string;
    readonly chamber: 'house' | 'senate';
    readonly startOn: string;
    readonly endOn?: string | null;
  },
): Promise<void> {
  await upsertByNaturalKey(
    db,
    terms,
    [
      {
        legislatorId: input.legislatorId,
        districtId: input.districtId,
        chamber: input.chamber,
        startOn: input.startOn,
        endOn: input.endOn ?? null,
        party: null,
        sourceRef: 'test',
      },
    ],
    { conflictTarget: [terms.legislatorId, terms.districtId, terms.startOn], managedColumns: [] },
  );
}

describe('legislator lookup (Postgres)', () => {
  const testDatabase = useTestDatabase();

  describe('AC4: exactly four districts, current legislators via terms', () => {
    beforeEach(async () => {
      await seedAll(testDatabase.db);
    });

    it('the Statehouse address resolves to IN-CD-07/IN-US-SEN/IN-SD-46/IN-HD-97 with 5 current legislators (1+2+1+1)', async () => {
      await insertStatehouseRoster(testDatabase.db);
      const http = httpOverStatehouseFixtures();
      const result = await lookupLegislatorsForAddress(
        { http, db: testDatabase.db, clock: { now: () => FIXED_NOW } },
        addressOf(STATEHOUSE_FIXTURE.input),
      );
      expect(result.ok).toBe(true);
      if (!result.ok) {
        return;
      }
      const representations = listRepresentations(result.value.legislators);
      expect(representations.map((r) => r.district.code)).toEqual([
        'IN-CD-07',
        'IN-US-SEN',
        'IN-SD-46',
        'IN-HD-97',
      ]);
      expect(representations.map((r) => r.district.censusGeoid)).toEqual([
        '1807',
        null,
        '18046',
        '18097',
      ]);
      expect(representations.map((r) => r.district.cycle)).toEqual([
        INDIANA_DISTRICT_CYCLE,
        INDIANA_DISTRICT_CYCLE,
        INDIANA_DISTRICT_CYCLE,
        INDIANA_DISTRICT_CYCLE,
      ]);
      const totalLegislators = representations.reduce((sum, r) => sum + r.legislators.length, 0);
      expect(totalLegislators).toBe(5);
      expect(isRosterComplete(result.value.legislators)).toBe(true);
    });

    it('lookupLegislatorsForDistricts(codes) gives the same four districts as the address path', async () => {
      await insertStatehouseRoster(testDatabase.db);
      const lookup = await lookupLegislatorsForDistricts(testDatabase.db, STATEHOUSE_CODES, {
        asOfDate: ASOF_DATE,
      });
      expect(listRepresentations(lookup).map((r) => r.district.code)).toEqual([
        'IN-CD-07',
        'IN-US-SEN',
        'IN-SD-46',
        'IN-HD-97',
      ]);
      expect(isRosterComplete(lookup)).toBe(true);
    });

    it('a vacancy (one seat with zero current legislators) is visible, not hidden', async () => {
      await insertStatehouseRoster(testDatabase.db, { except: ['stateRepresentative'] });
      const lookup = await lookupLegislatorsForDistricts(testDatabase.db, STATEHOUSE_CODES, {
        asOfDate: ASOF_DATE,
      });
      const house = listRepresentations(lookup).find((r) => r.seat === 'stateHouse');
      expect(house?.legislators).toEqual([]);
      expect(isRosterComplete(lookup)).toBe(false);
    });
  });

  describe('end_on boundaries (design: end_on is the inclusive last day in office)', () => {
    beforeEach(async () => {
      await seedAll(testDatabase.db);
    });

    it('yesterday excludes, today (inclusive) includes, tomorrow excludes, and open-ended includes', async () => {
      const districtId = await findDistrictId(testDatabase.db, 'IN-HD-97');
      const legIds = {
        endedYesterday: await insertTestLegislator(testDatabase.db, {
          slug: 'test-ended-yesterday',
          displayName: 'Ended Yesterday',
          level: 'state',
        }),
        endsToday: await insertTestLegislator(testDatabase.db, {
          slug: 'test-ends-today',
          displayName: 'Ends Today',
          level: 'state',
        }),
        startsTomorrow: await insertTestLegislator(testDatabase.db, {
          slug: 'test-starts-tomorrow',
          displayName: 'Starts Tomorrow',
          level: 'state',
        }),
        startsToday: await insertTestLegislator(testDatabase.db, {
          slug: 'test-starts-today',
          displayName: 'Starts Today',
          level: 'state',
        }),
        openEnded: await insertTestLegislator(testDatabase.db, {
          slug: 'test-open-ended',
          displayName: 'Open Ended',
          level: 'state',
        }),
      };
      await insertTestTerm(testDatabase.db, {
        legislatorId: legIds.endedYesterday,
        districtId,
        chamber: 'house',
        startOn: '2020-01-01',
        endOn: '2026-09-26',
      });
      await insertTestTerm(testDatabase.db, {
        legislatorId: legIds.endsToday,
        districtId,
        chamber: 'house',
        startOn: '2020-01-01',
        endOn: '2026-09-27',
      });
      await insertTestTerm(testDatabase.db, {
        legislatorId: legIds.startsTomorrow,
        districtId,
        chamber: 'house',
        startOn: '2026-09-28',
      });
      await insertTestTerm(testDatabase.db, {
        legislatorId: legIds.startsToday,
        districtId,
        chamber: 'house',
        startOn: '2026-09-27',
      });
      await insertTestTerm(testDatabase.db, {
        legislatorId: legIds.openEnded,
        districtId,
        chamber: 'house',
        startOn: '2018-01-01',
      });
      // A different district's otherwise-current term must never leak in.
      const otherDistrictId = await findDistrictId(testDatabase.db, 'IN-HD-100');
      const otherId = await insertTestLegislator(testDatabase.db, {
        slug: 'test-other-district',
        displayName: 'Other District',
        level: 'state',
      });
      await insertTestTerm(testDatabase.db, {
        legislatorId: otherId,
        districtId: otherDistrictId,
        chamber: 'house',
        startOn: '2020-01-01',
      });

      const current = await findCurrentLegislators(testDatabase.db, [districtId], ASOF_DATE);
      const ids = (current.get(districtId) ?? []).map((legislator) => legislator.legislatorId);
      expect(ids).toEqual([legIds.startsToday, legIds.endsToday, legIds.openEnded]);
      expect(ids).not.toContain(legIds.endedYesterday);
      expect(ids).not.toContain(legIds.startsTomorrow);
      expect(ids).not.toContain(otherId);
    });

    it('a removed term (markRowsRemoved) does not count, and restoring it (upsertByNaturalKey) counts again', async () => {
      const districtId = await findDistrictId(testDatabase.db, 'IN-HD-97');
      const legislatorId = await insertTestLegislator(testDatabase.db, {
        slug: 'test-removable-term',
        displayName: 'Removable Term',
        level: 'state',
      });
      const termInput = {
        legislatorId,
        districtId,
        chamber: 'house' as const,
        startOn: '2019-01-01',
        endOn: null,
      };
      const termId = await insertTestTerm(testDatabase.db, termInput);

      const beforeRemoval = await findCurrentLegislators(testDatabase.db, [districtId], ASOF_DATE);
      expect((beforeRemoval.get(districtId) ?? []).map((l) => l.legislatorId)).toContain(
        legislatorId,
      );

      await removeTestTerm(testDatabase.db, termId);
      const afterRemoval = await findCurrentLegislators(testDatabase.db, [districtId], ASOF_DATE);
      expect((afterRemoval.get(districtId) ?? []).map((l) => l.legislatorId)).not.toContain(
        legislatorId,
      );

      await restoreTestTerm(testDatabase.db, termInput);
      const afterRestoration = await findCurrentLegislators(
        testDatabase.db,
        [districtId],
        ASOF_DATE,
      );
      expect((afterRestoration.get(districtId) ?? []).map((l) => l.legislatorId)).toContain(
        legislatorId,
      );
    });

    it('an overlap (two open terms on one district) returns both, newest start first, and is not roster-complete', async () => {
      const districtId = await findDistrictId(testDatabase.db, 'IN-SD-46');
      const earlier = await insertTestLegislator(testDatabase.db, {
        slug: 'test-overlap-earlier',
        displayName: 'Overlap Earlier',
        level: 'state',
      });
      const later = await insertTestLegislator(testDatabase.db, {
        slug: 'test-overlap-later',
        displayName: 'Overlap Later',
        level: 'state',
      });
      await insertTestTerm(testDatabase.db, {
        legislatorId: earlier,
        districtId,
        chamber: 'senate',
        startOn: '2020-01-01',
      });
      await insertTestTerm(testDatabase.db, {
        legislatorId: later,
        districtId,
        chamber: 'senate',
        startOn: '2023-01-01',
      });

      const current = await findCurrentLegislators(testDatabase.db, [districtId], ASOF_DATE);
      expect((current.get(districtId) ?? []).map((l) => l.legislatorId)).toEqual([later, earlier]);

      const lookup = await lookupLegislatorsForDistricts(testDatabase.db, STATEHOUSE_CODES, {
        asOfDate: ASOF_DATE,
      });
      const stateSenate = listRepresentations(lookup).find((r) => r.seat === 'stateSenate');
      expect(stateSenate?.legislators).toHaveLength(2);
      expect(isRosterComplete(lookup)).toBe(false);
    });
  });

  describe('DistrictReferenceError (bad reference data is thrown, never silently trusted)', () => {
    it('not-found: an unseeded database lists every missing code', async () => {
      // Deliberately no seedAll(): districts is empty after useTestDatabase's truncation.
      await expect(
        findDistrictsByCodes(testDatabase.db, STATEHOUSE_CODES, INDIANA_DISTRICT_CYCLE),
      ).rejects.toMatchObject({
        constructor: DistrictReferenceError,
        problem: 'not-found',
        codes: expect.arrayContaining(['IN-CD-07', 'IN-US-SEN', 'IN-SD-46', 'IN-HD-97']),
      });
    });

    it('wrong-kind: a state senate code passed as the congressional slot is rejected', async () => {
      await seedAll(testDatabase.db);
      const badCodes = { ...STATEHOUSE_CODES, congressional: 'IN-SD-46' };
      await expect(
        findDistrictsByCodes(testDatabase.db, badCodes, INDIANA_DISTRICT_CYCLE),
      ).rejects.toMatchObject({
        constructor: DistrictReferenceError,
        problem: 'wrong-kind',
      });
    });

    it('geoid-mismatch: districts.census_geoid disagreeing with the Census response is rejected, from the address path', async () => {
      await seedAll(testDatabase.db);
      await insertStatehouseRoster(testDatabase.db);
      await testDatabase.db.execute(
        sql`update districts set census_geoid = '1808' where code = 'IN-CD-07' and cycle = ${INDIANA_DISTRICT_CYCLE}`,
      );
      const http = httpOverStatehouseFixtures();
      await expect(
        lookupLegislatorsForAddress(
          { http, db: testDatabase.db, clock: { now: () => FIXED_NOW } },
          addressOf(STATEHOUSE_FIXTURE.input),
        ),
      ).rejects.toMatchObject({ constructor: DistrictReferenceError, problem: 'geoid-mismatch' });
    });

    it('assertCensusGeoidsMatch is pure and independent of assertion order across all three Census seats', async () => {
      await seedAll(testDatabase.db);
      const districtsBySeat = await findDistrictsByCodes(
        testDatabase.db,
        STATEHOUSE_CODES,
        INDIANA_DISTRICT_CYCLE,
      );
      expect(() =>
        assertCensusGeoidsMatch(districtsBySeat, {
          congressional: '1807',
          stateSenate: '18046',
          stateHouse: '18097',
        }),
      ).not.toThrow();
      expect(() =>
        assertCensusGeoidsMatch(districtsBySeat, {
          congressional: 'WRONG',
          stateSenate: '18046',
          stateHouse: '18097',
        }),
      ).toThrow(DistrictReferenceError);
    });
  });

  describe('no-write (attack list: independent of the digest-based test, via a real READ ONLY transaction)', () => {
    beforeEach(async () => {
      await seedAll(testDatabase.db);
      await insertStatehouseRoster(testDatabase.db);
    });

    it('lookupLegislatorsForAddress runs to completion inside a Postgres READ ONLY transaction', async () => {
      const http = httpOverStatehouseFixtures();
      await withTransaction(testDatabase.db, async (tx) => {
        await tx.execute(sql`set transaction read only`);
        // If the implementation issued any INSERT/UPDATE/DELETE, node-postgres would reject with
        // Postgres error 25006 ("cannot execute ... in a read-only transaction") right here, and
        // this test would fail with that error rather than reaching the assertion below.
        const result = await lookupLegislatorsForAddress(
          { http, db: tx, clock: { now: () => FIXED_NOW } },
          addressOf(STATEHOUSE_FIXTURE.input),
        );
        expect(result.ok).toBe(true);
      });
    });

    it('lookupLegislatorsForDistricts runs to completion inside a Postgres READ ONLY transaction', async () => {
      await withTransaction(testDatabase.db, async (tx) => {
        await tx.execute(sql`set transaction read only`);
        const lookup = await lookupLegislatorsForDistricts(tx, STATEHOUSE_CODES, {
          asOfDate: ASOF_DATE,
        });
        expect(isRosterComplete(lookup)).toBe(true);
      });
    });
  });
});
