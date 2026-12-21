/**
 * Acceptance tests (Postgres) for the M1-14 fallback end to end: a Current miss that the 2020 Census
 * address list resolves, through `runLookupCommand`, to the same four districts and five
 * legislators as a Current hit. Derived from the card's AC1 to AC3 and AC6 and design §4.2: the
 * 2020 line on stdout, the `--json` document, the single log line, the GEOID cross-check that still
 * applies, and the "never" rules: no address, no point, no write and no DELETE on the new path.
 *
 * R1 is the recorded Current no-match; R2 and R3 are the Statehouse's recordings replayed by exact
 * URL, so a wrong request URL fails the run. The roster is synthetic (no real people).
 */
import { seedAll } from '@just-us/db';
import { listSchemaTableNames, useTestDatabase, withDeletesForbidden } from '@just-us/db/testing';
import { replayFetch } from '@just-us/shared';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  type CascadeRecordings,
  type CascadeRequestKind,
  type CascadeRoutes,
  fieldOf,
  findLeaks,
  LOCATION_REQUEST_FRAGMENTS,
  loadCascadeRecordings,
  logTextWithoutTimestamps,
  pointLeakFragments,
  routedFetch,
  STATEHOUSE_ADDRESS_FRAGMENTS,
} from '../testing/cascade-acceptance-support.js';
import { respondJson } from '../testing/fake-fetch.js';
import { STATEHOUSE_FIXTURE } from '../testing/geocoder-fixture-addresses.js';
import { fixtureAddressInput, GEOCODER_FIXTURE_DIRECTORY } from '../testing/geocoder-fixtures.js';
import {
  commandLogRecords,
  createLookupCommandHarness,
  findLocationLogKeys,
  findSafetyNetChanges,
  logRecordsWithMessage,
} from '../testing/lookup-command-harness.js';
import {
  insertStatehouseRoster,
  setDistrictCensusGeoid,
  snapshotAllTables,
} from '../testing/lookup-test-data.js';
import type { LookupArguments } from './lookup-arguments.js';
import { LOOKUP_EXIT_CODES } from './lookup-exit-codes.js';
import {
  LOOKUP_FAILED_MESSAGE,
  LOOKUP_FINISHED_MESSAGE,
  runLookupCommand,
} from './run-lookup-command.js';

const FIXED_NOW = Date.parse('2026-09-27T15:00:00Z');
const MATCHED = STATEHOUSE_FIXTURE.expected.matchedAddress;
const CURRENT = 'current-geographies' as const;
const LOCATIONS = 'fallback-locations' as const;
const POINT = 'point-geographies' as const;
const DISTRICT_CODES = ['IN-CD-07', 'IN-US-SEN', 'IN-SD-46', 'IN-HD-97'];
const COORDINATE_KEY = /coord|point|latitude|longitude|^(x|y|lat|lng|lon)$/i;
/** `Name (Party) · Chamber · IN-…`: one per legislator in the text report. */
const LEGISLATOR_HEADING = /· (U\.S\. House|U\.S\. Senate|Indiana Senate|Indiana House) · IN-/;

let recordings: CascadeRecordings;

beforeAll(async () => {
  recordings = await loadCascadeRecordings();
});

/** The Statehouse as if TIGER Current had no range for it: R1 misses; R2 and R3 replay the recordings. */
function gapRoutes(): CascadeRoutes {
  const replay = replayFetch({ directory: GEOCODER_FIXTURE_DIRECTORY });
  return {
    currentGeographies: respondJson(recordings.currentNoMatch),
    fallbackLocations: replay,
    pointGeographies: replay,
  };
}

/** Current matches the Statehouse: the recording is replayed by exact URL. */
function currentHitRoutes(): CascadeRoutes {
  return { currentGeographies: replayFetch({ directory: GEOCODER_FIXTURE_DIRECTORY }) };
}

function keysAtAnyDepth(value: unknown): ReadonlyArray<string> {
  if (Array.isArray(value)) {
    return value.flatMap(keysAtAnyDepth);
  }
  if (typeof value === 'object' && value !== null) {
    return Object.entries(value).flatMap(([key, child]) => [key, ...keysAtAnyDepth(child)]);
  }
  return [];
}

describe('the 2020 fallback end to end (Postgres)', () => {
  const testDatabase = useTestDatabase();

  async function seeded(options: Parameters<typeof insertStatehouseRoster>[1] = {}): Promise<void> {
    await seedAll(testDatabase.db);
    await insertStatehouseRoster(testDatabase.db, options);
  }

  async function run(
    routes: CascadeRoutes,
    overrides: Partial<Omit<LookupArguments, 'address'>> = {},
  ) {
    const routed = routedFetch(routes);
    const harness = createLookupCommandHarness({
      fetch: routed.fetch,
      db: testDatabase.db,
      now: FIXED_NOW,
    });
    const code = await runLookupCommand(harness.dependencies, {
      address: fixtureAddressInput(STATEHOUSE_FIXTURE.input),
      json: false,
      limit: 5,
      ...overrides,
    });
    return { code, output: harness.output, routed };
  }

  type Run = Awaited<ReturnType<typeof run>>;

  /** stderr and the log are scanned whole; stdout only for the point and the query shapes, since it shows the matched address. */
  function expectNoLocationLeak(result: Run): void {
    const point = [
      ...pointLeakFragments(recordings.statehousePoint),
      ...LOCATION_REQUEST_FRAGMENTS,
    ];
    expect(
      findLeaks(
        {
          stderr: result.output.stderr(),
          log: logTextWithoutTimestamps(result.output),
        },
        [...point, ...STATEHOUSE_ADDRESS_FRAGMENTS],
      ),
    ).toEqual([]);
    expect(findLeaks({ stdout: result.output.stdout() }, point)).toEqual([]);
    expect(findLocationLogKeys(result.output.logRecords())).toEqual([]);
    expect(findSafetyNetChanges(result.output.logLines())).toEqual([]);
  }

  function finishedLine(result: Run): Readonly<Record<string, unknown>> {
    const [line, ...others] = logRecordsWithMessage(result.output, LOOKUP_FINISHED_MESSAGE);
    expect(others).toEqual([]);
    if (line === undefined) {
      throw new Error('no finished line');
    }
    return line;
  }

  describe('on seeded reference data with a full roster', () => {
    it('resolves through the 2020 list: exit 0, the 2020 line first, four districts, five legislators', async () => {
      await seeded();
      const result = await run(gapRoutes());
      expect(result.code).toBe(LOOKUP_EXIT_CODES.resolved);
      expect(result.routed.kinds()).toEqual<CascadeRequestKind[]>([CURRENT, LOCATIONS, POINT]);
      const lines = result.output.stdout().split('\n');
      expect(lines.slice(0, 5)).toEqual([
        `Census matched (2020 Census address list): ${MATCHED}`,
        '  The current Census address list has no match for this address. Its location comes from the',
        '  2020 list; its districts come from the current maps.',
        '  Not your address? Re-run with the street, city, and ZIP code.',
        '',
      ]);
      for (const code of DISTRICT_CODES) {
        expect(lines.some((line) => line.trimStart().startsWith(code))).toBe(true);
      }
      expect(lines.filter((line) => LEGISLATOR_HEADING.test(line))).toHaveLength(5);
      expect(result.output.stdout().split(MATCHED).length - 1).toBe(1);
      expect(result.output.stderr()).toBe('');
      expectNoLocationLeak(result);
    });

    it('logs one finished line carrying benchmark census2020 and the same fields as a Current hit', async () => {
      await seeded();
      const fallback = await run(gapRoutes());
      const direct = await run(currentHitRoutes());
      const withoutNoise = (line: Readonly<Record<string, unknown>>) =>
        Object.fromEntries(
          Object.entries(line).filter(([key]) => !['time', 'durationMs'].includes(key)),
        );
      expect(withoutNoise(finishedLine(fallback))).toEqual({
        level: 30,
        component: 'lookup',
        msg: LOOKUP_FINISHED_MESSAGE,
        outcome: 'resolved',
        benchmark: 'census2020',
        districtCodes: DISTRICT_CODES,
        congressNumber: 120,
        legislatorCount: 5,
        rosterComplete: true,
      });
      expect(withoutNoise(finishedLine(direct))).toEqual({
        ...withoutNoise(finishedLine(fallback)),
        benchmark: 'current',
      });
      expect(commandLogRecords(fallback.output)).toHaveLength(1);
    });

    it('--json carries benchmark census2020 right after the matched address, with nothing that could hold a point', async () => {
      await seeded();
      const result = await run(gapRoutes(), { json: true });
      expect(result.code).toBe(LOOKUP_EXIT_CODES.resolved);
      const document: unknown = JSON.parse(result.output.stdout());
      expect(document).toMatchObject({
        outcome: 'resolved',
        matchedAddress: MATCHED,
        benchmark: 'census2020',
        rosterComplete: true,
        mapVintage: { congressNumber: 120, stateSenateMapYear: 2026, stateHouseMapYear: 2026 },
      });
      const keys = Object.keys(document as Record<string, unknown>);
      expect(keys[keys.indexOf('matchedAddress') + 1]).toBe('benchmark');
      expect(result.output.stdout().split(MATCHED).length - 1).toBe(1);
      expect(keysAtAnyDepth(document).filter((key) => COORDINATE_KEY.test(key))).toEqual([]);
      expect(result.output.stdout().trimEnd().split('\n')).toHaveLength(1);
      expect(result.output.stderr()).toBe('');
      expectNoLocationLeak(result);
    });

    it('a Current hit still says the current address list, in text and in --json, with one request', async () => {
      await seeded();
      const text = await run(currentHitRoutes());
      const json = await run(currentHitRoutes(), { json: true });
      expect(text.output.stdout().split('\n')[0]).toBe(
        `Census matched (current address list): ${MATCHED}`,
      );
      expect(text.output.stdout()).not.toContain('2020');
      expect(JSON.parse(json.output.stdout())).toMatchObject({ benchmark: 'current' });
      expect(text.routed.kinds()).toEqual([CURRENT]);
      expect(json.routed.kinds()).toEqual([CURRENT]);
    });

    it('both address lists give the same districts and the same people for the same place', async () => {
      await seeded();
      const fallback = await run(gapRoutes(), { json: true });
      const direct = await run(currentHitRoutes(), { json: true });
      const districtsOf = (result: Run): unknown =>
        (JSON.parse(result.output.stdout()) as { districts: unknown }).districts;
      expect(districtsOf(fallback)).toEqual(districtsOf(direct));
    });

    it('re-running the same lookup writes the same output and changes no table', async () => {
      await seeded();
      const before = await snapshotAllTables(testDatabase.db);
      const first = await run(gapRoutes());
      const afterFirst = await snapshotAllTables(testDatabase.db);
      const second = await run(gapRoutes());
      const afterSecond = await snapshotAllTables(testDatabase.db);
      expect(second.output.stdout()).toBe(first.output.stdout());
      expect(second.code).toBe(first.code);
      expect(afterFirst).toEqual(before);
      expect(afterSecond).toEqual(before);
    });

    it('writes nothing to any table for --json either', async () => {
      await seeded();
      const before = await snapshotAllTables(testDatabase.db);
      await run(gapRoutes(), { json: true });
      expect(await snapshotAllTables(testDatabase.db)).toEqual(before);
    });

    it('never deletes anything on the fallback path: every table rejects DELETE while it runs', async () => {
      await seeded();
      const result = await withDeletesForbidden(testDatabase.pool, listSchemaTableNames(), () =>
        run(gapRoutes()),
      );
      expect(result.code).toBe(LOOKUP_EXIT_CODES.resolved);
      expect(result.output.stdout()).toContain('Census matched (2020 Census address list)');
    });

    it('a stale seeded GEOID still stops a 2020 match: exit 9 after the three requests, nothing on stdout', async () => {
      await seeded();
      await setDistrictCensusGeoid(testDatabase.db, 'IN-CD-07', '1808');
      const result = await run(gapRoutes());
      expect(result.code).toBe(LOOKUP_EXIT_CODES.districtReferenceData);
      expect(result.routed.kinds()).toEqual([CURRENT, LOCATIONS, POINT]);
      expect(result.output.stdout()).toBe('');
      const stderrLines = result.output.stderr().trimEnd().split('\n');
      expect(stderrLines).toHaveLength(1);
      expect(stderrLines[0]).toMatch(/^lookup failed \(GEO_DISTRICT_REFERENCE\): /);
      const [failed] = logRecordsWithMessage(result.output, LOOKUP_FAILED_MESSAGE);
      expect(fieldOf(failed ?? {}, 'outcome')).toBe('failed');
      expect(logRecordsWithMessage(result.output, LOOKUP_FINISHED_MESSAGE)).toHaveLength(0);
      expectNoLocationLeak(result);
    });

    it('--limit 0 on the fallback path still resolves and prints no activity', async () => {
      await seeded();
      const result = await run(gapRoutes(), { json: true, limit: 0 });
      expect(result.code).toBe(LOOKUP_EXIT_CODES.resolved);
      expect(JSON.parse(result.output.stdout())).toMatchObject({ benchmark: 'census2020' });
    });
  });

  describe('on incomplete data', () => {
    it('a vacancy still resolves through the 2020 list, with the roster warning on stderr and nothing else', async () => {
      await seeded({ except: ['stateRepresentative'] });
      const result = await run(gapRoutes());
      expect(result.code).toBe(LOOKUP_EXIT_CODES.resolved);
      expect(result.output.stdout().split('\n')[0]).toBe(
        `Census matched (2020 Census address list): ${MATCHED}`,
      );
      expect(result.output.stderr()).toMatch(/IN-HD-97: expected 1 current legislator, found 0/);
      expect(fieldOf(finishedLine(result), 'rosterComplete')).toBe(false);
      expect(fieldOf(finishedLine(result), 'benchmark')).toBe('census2020');
    });

    it('unseeded districts are exit 9 on the fallback path too, and the stdout stays empty', async () => {
      const result = await run(gapRoutes());
      expect(result.code).toBe(LOOKUP_EXIT_CODES.districtReferenceData);
      expect(result.output.stdout()).toBe('');
      expect(result.routed.kinds()).toEqual([CURRENT, LOCATIONS, POINT]);
    });
  });
});
