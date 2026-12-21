import { type DatabaseExecutor, seedAll, sponsorships, votePositions } from '@just-us/db';
import { truncateAllTables, useTestDatabase } from '@just-us/db/testing';
import { type FetchFunction, replayFetch, unwrapOrThrow } from '@just-us/shared';
import { beforeEach, describe, expect, it } from 'vitest';
import { parseAddressInput } from '../address-input.js';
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
  commandLogRecords,
  createLookupCommandHarness,
  findForbiddenFragments,
  findLocationLogKeys,
  findSafetyNetChanges,
  type LookupCommandHarness,
  logRecordsWithMessage,
  withoutNoMatchGuidance,
} from '../testing/lookup-command-harness.js';
import {
  findSessionId,
  insertStatehouseRoster,
  insertTestBill,
  insertTestVote,
  replaceTestSponsorships,
  replaceTestVotePositions,
  rosterMember,
  snapshotAllTables,
} from '../testing/lookup-test-data.js';
import type { LookupArguments } from './lookup-arguments.js';
import { LOOKUP_EXIT_CODES } from './lookup-exit-codes.js';
import { renderMissText } from './render-lookup-report.js';
import {
  LOOKUP_FAILED_MESSAGE,
  LOOKUP_FINISHED_MESSAGE,
  runLookupCommand,
} from './run-lookup-command.js';

const FIXED_NOW = Date.parse('2026-09-27T15:00:00Z');
const MATCHED = STATEHOUSE_FIXTURE.expected.matchedAddress;
/** Design §8.5 (c): nothing a log line or stderr may contain, compared case-insensitively. */
const STATEHOUSE_FORBIDDEN = [
  STATEHOUSE_FIXTURE.input,
  MATCHED,
  'washington',
  '46204',
  '-86.16',
  '39.76',
  'address=',
  'onelineaddress?',
];
const NO_MATCH_FORBIDDEN = [
  NO_MATCH_FIXTURE.input,
  'nonexistent',
  'fixture way',
  '46204',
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

function expectNoLeak(harness: LookupCommandHarness, forbidden: ReadonlyArray<string>): void {
  expect(harness.output.rawLog().length).toBeGreaterThan(0);
  expect(findForbiddenFragments(harness.output.rawLog(), forbidden)).toEqual([]);
  expect(
    findForbiddenFragments(withoutNoMatchGuidance(harness.output.stderr()), forbidden),
  ).toEqual([]);
  expect(findLocationLogKeys(harness.output.logRecords())).toEqual([]);
  expect(findSafetyNetChanges(harness.output.logLines())).toEqual([]);
}

/**
 * `db`, with `onSelectFrom(table)` told the table of each `select(…).from(table)` as the query is
 * built, before it runs. The query itself is unchanged and runs to completion.
 */
function observingSelects(
  db: DatabaseExecutor,
  onSelectFrom: (table: unknown) => void,
): DatabaseExecutor {
  const observeFrom = (builder: object): object =>
    new Proxy(builder, {
      get(target, property, receiver): unknown {
        const value: unknown = Reflect.get(target, property, receiver);
        if (property !== 'from' || typeof value !== 'function') {
          return value;
        }
        return (...fromArguments: unknown[]): unknown => {
          onSelectFrom(fromArguments[0]);
          return Reflect.apply(value, target, fromArguments);
        };
      },
    });
  return new Proxy(db, {
    get(target, property, receiver): unknown {
      const value: unknown = Reflect.get(target, property, receiver);
      if (property !== 'select' || typeof value !== 'function') {
        return value;
      }
      return (...selectArguments: unknown[]): unknown => {
        const builder: unknown = Reflect.apply(value, target, selectArguments);
        return typeof builder === 'object' && builder !== null ? observeFrom(builder) : builder;
      };
    },
  });
}

describe('the lookup command end to end (Postgres + recorded geocoder)', () => {
  const testDatabase = useTestDatabase();

  function harness(): LookupCommandHarness {
    return createLookupCommandHarness({
      fetch: replayFetch({ directory: GEOCODER_FIXTURE_DIRECTORY }),
      db: testDatabase.db,
      now: FIXED_NOW,
    });
  }

  /** The Statehouse as if TIGER Current had no range for it: R1 misses, R2 and R3 replay (M1-14). */
  async function statehouseGapFetch(): Promise<FetchFunction> {
    return currentGapFetch({
      fetch: replayFetch({ directory: GEOCODER_FIXTURE_DIRECTORY }),
      gapInput: STATEHOUSE_FIXTURE.input,
      noMatchBody: await loadRecordedGeocoderBody(NO_MATCH_FIXTURE.input),
    });
  }

  async function fallbackHarness(): Promise<LookupCommandHarness> {
    return createLookupCommandHarness({
      fetch: await statehouseGapFetch(),
      db: testDatabase.db,
      now: FIXED_NOW,
    });
  }

  beforeEach(async () => {
    await seedAll(testDatabase.db);
  });

  async function insertActivity(): Promise<void> {
    const roster = await insertStatehouseRoster(testDatabase.db);
    const representative = rosterMember(roster, 'representative');
    const federalSessionId = await findSessionId(testDatabase.db, 'federal', '119');
    const billId = await insertTestBill(testDatabase.db, {
      sessionId: federalSessionId,
      level: 'federal',
      chamber: 'house',
      billType: 'hr',
      number: 1234,
      identifier: 'H.R. 1234',
      slug: 'hr-1234-119',
      title: 'Synthetic Example Act',
      introducedOn: '2026-07-14',
    });
    await replaceTestSponsorships(testDatabase.db, billId, [
      {
        sourceKey: 'sponsor',
        legislatorId: representative.legislatorId,
        sponsorName: representative.displayName,
        role: 'sponsor',
        isPrimary: true,
      },
    ]);
    const voteId = await insertTestVote(testDatabase.db, {
      sessionId: federalSessionId,
      level: 'federal',
      chamber: 'house',
      sourceId: '119-2-999',
      votedOn: '2026-09-24',
      question: 'On Passage',
      result: 'Passed',
      billId,
    });
    await replaceTestVotePositions(testDatabase.db, voteId, [
      {
        voterKey: 'bioguide:TEST07',
        voterName: representative.displayName,
        legislatorId: representative.legislatorId,
        option: 'yes',
      },
    ]);
  }

  describe('the first Ctrl-C after the Census answered (M1-11)', () => {
    it.each([
      [
        'on the first database query',
        'after-legislator-lookup',
        (_table: unknown): boolean => true,
      ],
      [
        'on the first recent-activity query',
        'after-recent-activity',
        (table: unknown): boolean => table === sponsorships || table === votePositions,
      ],
    ] as const)(
      'aborted %s: exits 130 with nothing on stdout (%s)',
      async (_when, phase, abortsAt) => {
        await insertActivity();
        const interruption = new AbortController();
        const run = harness();
        const exitCode = await runLookupCommand(
          {
            ...run.dependencies,
            db: observingSelects(testDatabase.db, (table) => {
              if (abortsAt(table)) {
                interruption.abort();
              }
            }),
          },
          argumentsFor(STATEHOUSE_FIXTURE.input),
          interruption.signal,
        );

        expect(interruption.signal.aborted).toBe(true);
        expect(exitCode).toBe(LOOKUP_EXIT_CODES.interrupted);
        expect(run.output.stdout()).toBe('');
        expect(run.output.stderr()).toBe(
          `lookup failed (GEO_LOOKUP_INTERRUPTED): Lookup interrupted ${phase}.\n`,
        );
        expect(commandLogRecords(run.output)).toEqual([
          expect.objectContaining({
            outcome: 'failed',
            msg: LOOKUP_FAILED_MESSAGE,
            err: expect.objectContaining({
              code: 'GEO_LOOKUP_INTERRUPTED',
              context: { phase },
            }),
          }),
        ]);
        expectNoLeak(run, STATEHOUSE_FORBIDDEN);
      },
    );
  });

  it('prints the confirmation once and five legislators, and logs one address-free line (text)', async () => {
    await insertActivity();
    const run = harness();
    const exitCode = await runLookupCommand(
      run.dependencies,
      argumentsFor(STATEHOUSE_FIXTURE.input),
    );

    expect(exitCode).toBe(LOOKUP_EXIT_CODES.resolved);
    const stdout = run.output.stdout();
    expect(stdout.split(MATCHED)).toHaveLength(2);
    expect(stdout.startsWith(`Census matched (current address list): ${MATCHED}\n`)).toBe(true);
    const legislatorLines = stdout
      .split('\n')
      .filter((line) => /^ {2}\S.* · (U\.S\.|Indiana) (House|Senate) · IN-/.test(line));
    expect(legislatorLines).toEqual([
      '  Test Representative CD-07 (Democratic) · U.S. House · IN-CD-07',
      '  Test Senator Class I (Republican) · U.S. Senate · IN-US-SEN',
      '  Test Senator Class III (Republican) · U.S. Senate · IN-US-SEN',
      '  Test State Senator SD-46 (Democratic) · Indiana Senate · IN-SD-46',
      '  Test State Representative HD-97 (Democratic) · Indiana House · IN-HD-97',
    ]);
    expect(stdout).toContain(
      '    Sponsored  2026-07-14  H.R. 1234  Synthetic Example Act  (sponsor)',
    );
    expect(stdout).toContain(
      '    Voted      2026-09-24  Yes  On Passage · H.R. 1234 Synthetic Example Act · Passed',
    );
    expect(run.output.stderr()).toBe('');

    const records = commandLogRecords(run.output);
    expect(records).toEqual([
      {
        level: 30,
        time: expect.any(String),
        component: 'lookup',
        outcome: 'resolved',
        benchmark: 'current',
        districtCodes: ['IN-CD-07', 'IN-US-SEN', 'IN-SD-46', 'IN-HD-97'],
        congressNumber: 120,
        legislatorCount: 5,
        rosterComplete: true,
        durationMs: 0,
        msg: LOOKUP_FINISHED_MESSAGE,
      },
    ]);
    const [httpLine] = logRecordsWithMessage(run.output, 'HTTP request completed');
    expect(httpLine).toMatchObject({
      endpoint: 'GET https://geocoding.geo.census.gov/geocoder/geographies/onelineaddress',
      status: 200,
      attempts: 1,
    });
    expectNoLeak(run, STATEHOUSE_FORBIDDEN);
  });

  it('prints one JSON document with the confirmation once (--json), logs to the logger only', async () => {
    await insertActivity();
    const run = harness();
    const exitCode = await runLookupCommand(
      run.dependencies,
      argumentsFor(STATEHOUSE_FIXTURE.input, { json: true, limit: 3 }),
    );
    expect(exitCode).toBe(LOOKUP_EXIT_CODES.resolved);
    const stdout = run.output.stdout();
    expect(stdout.split(MATCHED)).toHaveLength(2);
    const document = JSON.parse(stdout);
    expect(document).toMatchObject({
      outcome: 'resolved',
      matchedAddress: MATCHED,
      asOfDate: '2026-09-27',
      cycle: '2022',
      rosterComplete: true,
    });
    expect(
      document.districts.flatMap(
        (district: { legislators: ReadonlyArray<unknown> }) => district.legislators,
      ),
    ).toHaveLength(5);
    expect(document.districts[0].legislators[0].recentSponsorships).toEqual([
      {
        billIdentifier: 'H.R. 1234',
        billTitle: 'Synthetic Example Act',
        billSlug: 'hr-1234-119',
        role: 'sponsor',
        isPrimary: true,
        activityOn: '2026-07-14',
      },
    ]);
    expect(document.districts[0].legislators[0].recentVotes).toHaveLength(1);
    expect(run.output.stderr()).toBe('');
    expectNoLeak(run, STATEHOUSE_FORBIDDEN);
  });

  it('skips recent activity with --limit 0', async () => {
    await insertActivity();
    const run = harness();
    await runLookupCommand(run.dependencies, argumentsFor(STATEHOUSE_FIXTURE.input, { limit: 0 }));
    expect(run.output.stdout()).not.toContain('Sponsored');
    expect(run.output.stdout()).not.toContain('Voted');
  });

  it('exits 3 for the no-match fixture without leaking it', async () => {
    const run = harness();
    expect(await runLookupCommand(run.dependencies, argumentsFor(NO_MATCH_FIXTURE.input))).toBe(
      LOOKUP_EXIT_CODES.noMatch,
    );
    expect(run.output.stdout()).toBe('');
    // stderr is exactly the fixed guidance: the one text the leak scan removes, and only whole.
    expect(run.output.stderr()).toBe(
      renderMissText({ kind: 'no-match', benchmarksTried: ['current', 'census2020'] }),
    );
    expect(commandLogRecords(run.output)).toEqual([
      expect.objectContaining({ outcome: 'no-match', benchmarksTried: ['current', 'census2020'] }),
    ]);
    expectNoLeak(run, NO_MATCH_FORBIDDEN);
  });

  it('exits 0 on a vacancy, warning on stderr with codes only', async () => {
    await insertStatehouseRoster(testDatabase.db, { except: ['stateRepresentative'] });
    const run = harness();
    expect(
      await runLookupCommand(
        run.dependencies,
        argumentsFor(STATEHOUSE_FIXTURE.input, { limit: 0 }),
      ),
    ).toBe(LOOKUP_EXIT_CODES.resolved);
    expect(run.output.stdout()).toContain('  none on record · Indiana House · IN-HD-97\n');
    expect(run.output.stderr()).toBe(
      'IN-HD-97: expected 1 current legislator, found 0; has `just ingest indiana` run?\n',
    );
    expect(commandLogRecords(run.output)).toEqual([
      expect.objectContaining({ outcome: 'resolved', legislatorCount: 4, rosterComplete: false }),
    ]);
    expectNoLeak(run, STATEHOUSE_FORBIDDEN);
  });

  it('exits 9 when the reference data is missing, without leaking the address', async () => {
    await truncateAllTables(testDatabase.db);
    const run = harness();
    expect(await runLookupCommand(run.dependencies, argumentsFor(STATEHOUSE_FIXTURE.input))).toBe(
      LOOKUP_EXIT_CODES.districtReferenceData,
    );
    expect(run.output.stderr()).toBe(
      'lookup failed (GEO_DISTRICT_REFERENCE): No districts rows for IN-CD-07, IN-US-SEN, IN-SD-46, IN-HD-97 (cycle 2022). Seed reference data: just db-seed (npm run -w @just-us/db seed).\n',
    );
    expect(commandLogRecords(run.output)).toEqual([
      expect.objectContaining({
        level: 50,
        outcome: 'failed',
        err: expect.objectContaining({ code: 'GEO_DISTRICT_REFERENCE' }),
      }),
    ]);
    expectNoLeak(run, STATEHOUSE_FORBIDDEN);
  });

  describe('the 2020 Census fallback end to end (M1-14)', () => {
    const FALLBACK_MATCHED = STATEHOUSE_FALLBACK_PATH_FIXTURE.expected.matchedAddress;
    /** Design §8.1 AC 3 (a): nothing a log line or stderr may contain, compared case-insensitively. */
    const FALLBACK_FORBIDDEN = [
      STATEHOUSE_FIXTURE.input,
      FALLBACK_MATCHED,
      'washington',
      '46204',
      '-86.1617',
      '39.7672',
      '-86.16',
      '39.76',
      'address=',
      '?x=',
      '&y=',
      'onelineaddress?',
      'coordinates?',
    ];
    /** AC 3 (b): what stdout may not contain besides its one matched address. */
    const POINT_FRAGMENTS = ['-86.1617', '39.7672', '161791915136', '767217599485', '?x=', '&y='];
    /** AC 3 (c): a JSON key that could hold a point. A bare `lat` would flag `legislators`. */
    const POINT_KEY_PATTERN = /coord|point|latitude|longitude|^(x|y|lat|lng|lon)$/i;
    const HTTP_COMPLETED_MESSAGE = 'HTTP request completed';
    const CENSUS = 'GET https://geocoding.geo.census.gov/geocoder';

    function jsonKeys(value: unknown): ReadonlyArray<string> {
      if (Array.isArray(value)) {
        return value.flatMap(jsonKeys);
      }
      if (typeof value === 'object' && value !== null) {
        return Object.entries(value).flatMap(([key, child]) => [key, ...jsonKeys(child)]);
      }
      return [];
    }

    /** AC 3 (a), (d), (e): every log line and stderr, for either output mode. */
    function expectFallbackLogsClean(run: LookupCommandHarness): void {
      expect(findForbiddenFragments(run.output.rawLog(), FALLBACK_FORBIDDEN)).toEqual([]);
      expect(findForbiddenFragments(run.output.stderr(), FALLBACK_FORBIDDEN)).toEqual([]);
      expect(findLocationLogKeys(run.output.logRecords())).toEqual([]);
      expect(findSafetyNetChanges(run.output.logLines())).toEqual([]);
      expect(commandLogRecords(run.output)).toEqual([
        {
          level: 30,
          time: expect.any(String),
          component: 'lookup',
          outcome: 'resolved',
          benchmark: 'census2020',
          districtCodes: ['IN-CD-07', 'IN-US-SEN', 'IN-SD-46', 'IN-HD-97'],
          congressNumber: 120,
          legislatorCount: 5,
          rosterComplete: true,
          durationMs: 0,
          msg: LOOKUP_FINISHED_MESSAGE,
        },
      ]);
      expect(
        logRecordsWithMessage(run.output, HTTP_COMPLETED_MESSAGE).map(
          // biome-ignore lint/complexity/useLiteralKeys: a parsed log record is Record<string, unknown>
          (record) => record['endpoint'],
        ),
      ).toEqual([
        `${CENSUS}/geographies/onelineaddress`,
        `${CENSUS}/locations/onelineaddress`,
        `${CENSUS}/geographies/coordinates`,
      ]);
    }

    it('resolves through the 2020 list and says so on the confirmation line (text)', async () => {
      await insertActivity();
      const run = await fallbackHarness();
      expect(await runLookupCommand(run.dependencies, argumentsFor(STATEHOUSE_FIXTURE.input))).toBe(
        LOOKUP_EXIT_CODES.resolved,
      );

      const stdout = run.output.stdout();
      expect(
        stdout.startsWith(
          `Census matched (2020 Census address list): 200 W WASHINGTON ST, INDIANAPOLIS, IN, 46204\n`,
        ),
      ).toBe(true);
      expect(stdout.split('\n').slice(1, 4)).toEqual([
        '  The current Census address list has no match for this address. Its location comes from the',
        '  2020 list; its districts come from the current maps.',
        '  Not your address? Re-run with the street, city, and ZIP code.',
      ]);
      const legislatorLines = stdout
        .split('\n')
        .filter((line) => /^ {2}\S.* · (U\.S\.|Indiana) (House|Senate) · IN-/.test(line));
      expect(legislatorLines).toEqual([
        '  Test Representative CD-07 (Democratic) · U.S. House · IN-CD-07',
        '  Test Senator Class I (Republican) · U.S. Senate · IN-US-SEN',
        '  Test Senator Class III (Republican) · U.S. Senate · IN-US-SEN',
        '  Test State Senator SD-46 (Democratic) · Indiana Senate · IN-SD-46',
        '  Test State Representative HD-97 (Democratic) · Indiana House · IN-HD-97',
      ]);
      // AC 3 (b): the matched address once, and no part of the point.
      expect(stdout.split(FALLBACK_MATCHED)).toHaveLength(2);
      expect(findForbiddenFragments(stdout, POINT_FRAGMENTS)).toEqual([]);
      expect(run.output.stderr()).toBe('');
      expectFallbackLogsClean(run);
    });

    it('reports benchmark census2020 in one JSON document with no point-shaped key (--json)', async () => {
      await insertActivity();
      const run = await fallbackHarness();
      expect(
        await runLookupCommand(
          run.dependencies,
          argumentsFor(STATEHOUSE_FIXTURE.input, { json: true }),
        ),
      ).toBe(LOOKUP_EXIT_CODES.resolved);

      const stdout = run.output.stdout();
      expect(stdout.split(FALLBACK_MATCHED)).toHaveLength(2);
      expect(findForbiddenFragments(stdout, POINT_FRAGMENTS)).toEqual([]);
      const document = JSON.parse(stdout);
      expect(document).toMatchObject({
        outcome: 'resolved',
        matchedAddress: FALLBACK_MATCHED,
        benchmark: 'census2020',
        mapVintage: { congressNumber: 120, stateSenateMapYear: 2026, stateHouseMapYear: 2026 },
        rosterComplete: true,
      });
      expect(
        document.districts.map((district: { censusGeoid: string | null }) => district.censusGeoid),
      ).toEqual(['1807', null, '18046', '18097']);
      expect(jsonKeys(document).filter((key) => POINT_KEY_PATTERN.test(key))).toEqual([]);
      expect(run.output.stderr()).toBe('');
      expectFallbackLogsClean(run);
    });
  });

  it('writes nothing to the database in any mode', async () => {
    await insertActivity();
    const before = await snapshotAllTables(testDatabase.db);
    for (const args of [
      argumentsFor(STATEHOUSE_FIXTURE.input),
      argumentsFor(STATEHOUSE_FIXTURE.input, { json: true }),
      argumentsFor(NO_MATCH_FIXTURE.input),
    ]) {
      await runLookupCommand(harness().dependencies, args);
    }
    // The fallback path, in both output modes, writes nothing either.
    for (const json of [false, true]) {
      const run = await fallbackHarness();
      expect(
        await runLookupCommand(run.dependencies, argumentsFor(STATEHOUSE_FIXTURE.input, { json })),
      ).toBe(LOOKUP_EXIT_CODES.resolved);
    }
    expect(await snapshotAllTables(testDatabase.db)).toEqual(before);
  });
});
