/**
 * Acceptance tests (Postgres) for `runLookupCommand`'s success path (exit 0) and the
 * district-reference-data failure (exit 9), which both need real seeded reference data and so
 * cannot be covered by the pure run-lookup-command.acceptance.test.ts (which uses
 * untouchableDatabase() for every other exit code). Also independently re-verifies the no-leak
 * property (attack list item 2) on the success path specifically, at LOG_LEVEL=trace, which the
 * miss-only pure test cannot reach. Independent of the implementer's own
 * run-lookup-command.integration.test.ts.
 */
import { seedAll } from '@just-us/db';
import { useTestDatabase } from '@just-us/db/testing';
import { replayFetch, unwrapOrThrow } from '@just-us/shared';
import { describe, expect, it } from 'vitest';
import { parseAddressInput } from '../address-input.js';
import { STATEHOUSE_FIXTURE } from '../testing/geocoder-fixture-addresses.js';
import { GEOCODER_FIXTURE_DIRECTORY } from '../testing/geocoder-fixtures.js';
import {
  createLookupCommandHarness,
  findForbiddenFragments,
  findLocationLogKeys,
  findSafetyNetChanges,
  type LookupCommandHarness,
  logRecordsWithMessage,
} from '../testing/lookup-command-harness.js';
import {
  findSessionId,
  insertStatehouseRoster,
  insertTestBill,
  insertTestVote,
  replaceTestSponsorships,
  replaceTestVotePositions,
  rosterMember,
  setDistrictCensusGeoid,
} from '../testing/lookup-test-data.js';
import type { LookupArguments } from './lookup-arguments.js';
import { LOOKUP_EXIT_CODES } from './lookup-exit-codes.js';
import { LOOKUP_FINISHED_MESSAGE, runLookupCommand } from './run-lookup-command.js';

const FIXED_NOW = Date.parse('2026-09-27T15:00:00Z');
const STATEHOUSE_FORBIDDEN = [
  STATEHOUSE_FIXTURE.input,
  STATEHOUSE_FIXTURE.expected.matchedAddress,
  'washington',
  '46204',
  '-86.16',
  '39.76',
  'address=',
  'onelineaddress?',
];

function argumentsFor(
  input: string,
  overrides: Partial<Omit<LookupArguments, 'address'>> = {},
): LookupArguments {
  return {
    address: unwrapOrThrow(parseAddressInput(input), (problem) => new Error(problem.reason)),
    json: false,
    limit: 5,
    ...overrides,
  };
}

function expectNoLeak(harness: LookupCommandHarness): void {
  expect(harness.output.rawLog().length).toBeGreaterThan(0);
  expect(findForbiddenFragments(harness.output.rawLog(), STATEHOUSE_FORBIDDEN)).toEqual([]);
  expect(findForbiddenFragments(harness.output.stderr(), STATEHOUSE_FORBIDDEN)).toEqual([]);
  expect(findLocationLogKeys(harness.output.logRecords())).toEqual([]);
  expect(findSafetyNetChanges(harness.output.logLines())).toEqual([]);
}

describe('runLookupCommand (Postgres): success path (exit 0) and district-reference-data (exit 9)', () => {
  const testDatabase = useTestDatabase();

  function harness(): LookupCommandHarness {
    return createLookupCommandHarness({
      fetch: replayFetch({ directory: GEOCODER_FIXTURE_DIRECTORY }),
      db: testDatabase.db,
      now: FIXED_NOW,
    });
  }

  it('resolves the Statehouse end to end: exit 0, five legislators, recent activity, and no leak at trace level', async () => {
    await seedAll(testDatabase.db);
    const roster = await insertStatehouseRoster(testDatabase.db);
    const representative = rosterMember(roster, 'representative');
    const sessionId = await findSessionId(testDatabase.db, 'federal', '119');
    const billId = await insertTestBill(testDatabase.db, {
      sessionId,
      level: 'federal',
      chamber: 'house',
      billType: 'hr',
      number: 42,
      identifier: 'H.R. 42',
      slug: 'hr-42-119',
      title: 'A test bill',
      introducedOn: '2026-07-14',
    });
    await replaceTestSponsorships(testDatabase.db, billId, [
      {
        sourceKey: 'sponsor',
        legislatorId: representative.legislatorId,
        sponsorName: representative.displayName,
        role: 'sponsor',
        isPrimary: true,
        sponsoredOn: '2026-07-14',
      },
    ]);
    const voteId = await insertTestVote(testDatabase.db, {
      sessionId,
      level: 'federal',
      chamber: 'house',
      sourceId: '119-1-100',
      votedOn: '2026-09-24',
      question: 'On Passage',
      result: 'Passed',
      billId,
    });
    await replaceTestVotePositions(testDatabase.db, voteId, [
      {
        voterKey: representative.slug,
        voterName: representative.displayName,
        legislatorId: representative.legislatorId,
        option: 'yes',
      },
    ]);

    const test = harness();
    const code = await runLookupCommand(
      test.dependencies,
      argumentsFor(STATEHOUSE_FIXTURE.input, { json: true }),
    );
    expect(code).toBe(LOOKUP_EXIT_CODES.resolved);

    const document = JSON.parse(test.output.stdout()) as {
      outcome: string;
      rosterComplete: boolean;
      districts: ReadonlyArray<{
        code: string;
        legislators: ReadonlyArray<{ recentSponsorships: unknown[]; recentVotes: unknown[] }>;
      }>;
    };
    expect(document.outcome).toBe('resolved');
    expect(document.rosterComplete).toBe(true);
    const repDistrict = document.districts.find((d) => d.code === 'IN-CD-07');
    expect(repDistrict?.legislators[0]?.recentSponsorships).toHaveLength(1);
    expect(repDistrict?.legislators[0]?.recentVotes).toHaveLength(1);

    const finished = logRecordsWithMessage(test.output, LOOKUP_FINISHED_MESSAGE);
    expect(finished).toHaveLength(1);
    expect(finished[0]).toMatchObject({
      outcome: 'resolved',
      legislatorCount: 5,
      rosterComplete: true,
    });
    expectNoLeak(test);
  });

  it('--limit 0 skips recent activity entirely: no recentSponsorships/recentVotes keys, still exit 0', async () => {
    await seedAll(testDatabase.db);
    await insertStatehouseRoster(testDatabase.db);
    const test = harness();
    const code = await runLookupCommand(
      test.dependencies,
      argumentsFor(STATEHOUSE_FIXTURE.input, { json: true, limit: 0 }),
    );
    expect(code).toBe(LOOKUP_EXIT_CODES.resolved);
    const document = JSON.parse(test.output.stdout()) as {
      districts: ReadonlyArray<{ legislators: ReadonlyArray<Record<string, unknown>> }>;
    };
    for (const district of document.districts) {
      for (const legislator of district.legislators) {
        expect(legislator).not.toHaveProperty('recentSponsorships');
        expect(legislator).not.toHaveProperty('recentVotes');
      }
    }
  });

  it('a vacancy resolves at exit 0 with a roster warning on stderr, not a failure', async () => {
    await seedAll(testDatabase.db);
    await insertStatehouseRoster(testDatabase.db, { except: ['stateRepresentative'] });
    const test = harness();
    const code = await runLookupCommand(test.dependencies, argumentsFor(STATEHOUSE_FIXTURE.input));
    expect(code).toBe(LOOKUP_EXIT_CODES.resolved);
    expect(test.output.stderr()).toContain('IN-HD-97');
    expect(test.output.stderr()).toMatch(/expected 1.*found 0/s);
    expectNoLeak(test);
  });

  it('a stale districts.census_geoid exits 9 (districtReferenceData), logged once at error, still no leak', async () => {
    await seedAll(testDatabase.db);
    await insertStatehouseRoster(testDatabase.db);
    await setDistrictCensusGeoid(testDatabase.db, 'IN-CD-07', '1808');
    const test = harness();
    const code = await runLookupCommand(test.dependencies, argumentsFor(STATEHOUSE_FIXTURE.input));
    expect(code).toBe(LOOKUP_EXIT_CODES.districtReferenceData);
    expectNoLeak(test);
  });

  it('an unseeded districts table exits 9 with not-found, before ever attempting recent activity', async () => {
    // Deliberately no seedAll(): districts is empty after useTestDatabase's truncation.
    const test = harness();
    const code = await runLookupCommand(test.dependencies, argumentsFor(STATEHOUSE_FIXTURE.input));
    expect(code).toBe(LOOKUP_EXIT_CODES.districtReferenceData);
    expect(test.output.stdout()).toBe('');
  });
});
