/**
 * Acceptance tests for how `just lookup` reports the M1-14 cascade, derived from the card's AC2, AC3,
 * AC6 and AC7 and design §3.8 and §4: the exit codes (unchanged), the stdout and `--json` documents,
 * the single log line, the no-match guidance text, and what never reaches stdout, stderr or a log.
 * Every run uses `untouchableDatabase()`, which independently proves a miss or a failure returns
 * before any database access. Resolved reports are rendered from a synthetic roster (no real
 * people); the database path has its own file (lookup-fallback.acceptance.integration.test.ts).
 *
 * Also proves how wide the stderr exemptions are. Command-level scans remove only the whole no-match
 * guidance as printed (`withoutNoMatchGuidance`), so an echo of the Statehouse input, which equals
 * one of the guidance examples, is still caught. `withoutGuidanceExamples`, kept for scans of the
 * rendered guidance itself, removes exactly the two example strings (`NO_MATCH_GUIDANCE_EXAMPLES`)
 * and an address-shaped string anywhere else is still caught; its one blind spot (that same echo)
 * no longer reaches a command-level scan, and exact-equality asserts on stderr remain.
 */
import { inspect } from 'node:util';
import {
  createHttpClient,
  instantClock,
  replayFetch,
  SHARED_ERROR_CODES,
  scrubStreetAddresses,
} from '@just-us/shared';
import { beforeAll, describe, expect, it } from 'vitest';
import type { DistrictSeat } from '../districts/district-seats.js';
import type { DistrictResolution, ResolutionMiss } from '../districts/resolve-districts.js';
import { GEO_ERROR_CODES } from '../errors.js';
import {
  assembleLegislatorLookup,
  type CurrentLegislator,
  type DistrictSummary,
} from '../lookup/assemble-legislator-lookup.js';
import type { AddressLookup } from '../lookup/lookup-legislators.js';
import { resolveDistrictsForAddress } from '../lookup/resolve-districts-for-address.js';
import {
  addressInputOf,
  type CascadeRecordings,
  type CascadeRequestKind,
  type CascadeRoutes,
  fieldOf,
  findLeaks,
  inOrder,
  LOCATION_REQUEST_FRAGMENTS,
  loadCascadeRecordings,
  logTextWithoutTimestamps,
  pointLeakFragments,
  respondFromUrl,
  respondRaw,
  respondRedirect,
  routedFetch,
  STATEHOUSE_ADDRESS_FRAGMENTS,
  statehouseGapRoutes,
} from '../testing/cascade-acceptance-support.js';
import {
  type FetchStep,
  failWithNetworkError,
  hangUntilAborted,
  respondJson,
  respondText,
} from '../testing/fake-fetch.js';
import {
  NO_MATCH_FIXTURE,
  STATEHOUSE_FIXTURE,
  WEST_OHIO_STREET_FIXTURE,
} from '../testing/geocoder-fixture-addresses.js';
import {
  GEOCODER_FIXTURE_DIRECTORY,
  withLocationMatchCount,
  withMatches,
  withoutLayer,
  withPlaceholderFeature,
  withStateFips,
} from '../testing/geocoder-fixtures.js';
import {
  commandLogRecords,
  createLookupCommandHarness,
  findForbiddenFragments,
  findLocationLogKeys,
  findSafetyNetChanges,
  logRecordsWithMessage,
  withoutGuidanceExamples,
  withoutNoMatchGuidance,
} from '../testing/lookup-command-harness.js';
import { untouchableDatabase } from '../testing/untouchable-database.js';
import type { LookupArguments } from './lookup-arguments.js';
import { exitCodeForMiss, LOOKUP_EXIT_CODES, type LookupExitCode } from './lookup-exit-codes.js';
import {
  NO_MATCH_EXAMPLE_ADDRESS,
  NO_MATCH_EXAMPLE_INTERSECTION,
  NO_MATCH_GUIDANCE_EXAMPLES,
  renderLookupReportJson,
  renderLookupReportText,
  renderMissJson,
  renderMissText,
} from './render-lookup-report.js';
import {
  LOOKUP_FAILED_MESSAGE,
  LOOKUP_FINISHED_MESSAGE,
  runLookupCommand,
} from './run-lookup-command.js';

const FIXED_NOW = Date.parse('2026-10-03T15:00:00Z');
const PINO_INFO_LEVEL = 30;
const PINO_ERROR_LEVEL = 50;

const CURRENT = 'current-geographies' as const;
const LOCATIONS = 'fallback-locations' as const;
const POINT = 'point-geographies' as const;

const FALLBACK_NOTE =
  'Matched only in the 2020 Census address list; the current list has no match for it.';

let recordings: CascadeRecordings;

beforeAll(async () => {
  recordings = await loadCascadeRecordings();
});

function argumentsFor(
  input: string,
  overrides: Partial<Omit<LookupArguments, 'address'>> = {},
): LookupArguments {
  return { address: addressInputOf(input), json: false, limit: 5, ...overrides };
}

async function runCommand(
  routes: CascadeRoutes,
  input: string,
  overrides: Partial<Omit<LookupArguments, 'address'>> = {},
) {
  const routed = routedFetch(routes);
  const harness = createLookupCommandHarness({
    fetch: routed.fetch,
    db: untouchableDatabase(),
    now: FIXED_NOW,
  });
  const code = await runLookupCommand(harness.dependencies, argumentsFor(input, overrides));
  return { code, output: harness.output, routed };
}

type CommandRun = Awaited<ReturnType<typeof runCommand>>;

/** What no channel of a run may hold, whatever the run: the point, the Statehouse address, the query shapes. */
function expectNoLocationInAnyChannel(
  run: CommandRun,
  extraFragments: ReadonlyArray<string> = [],
): void {
  const fragments = [
    ...pointLeakFragments(recordings.statehousePoint),
    ...LOCATION_REQUEST_FRAGMENTS,
    ...STATEHOUSE_ADDRESS_FRAGMENTS,
    ...extraFragments,
  ];
  expect(
    findLeaks(
      {
        stdout: run.output.stdout(),
        stderr: withoutNoMatchGuidance(run.output.stderr()),
        log: logTextWithoutTimestamps(run.output),
      },
      fragments,
    ),
  ).toEqual([]);
  expect(findLocationLogKeys(run.output.logRecords())).toEqual([]);
  expect(findSafetyNetChanges(run.output.logLines())).toEqual([]);
}

const LOG_ENVELOPE_KEYS = ['component', 'durationMs', 'level', 'msg', 'time'];

/** The finished line's own fields: everything except pino's envelope. */
function finishedFields(run: CommandRun): Readonly<Record<string, unknown>> {
  const finished = logRecordsWithMessage(run.output, LOOKUP_FINISHED_MESSAGE);
  expect(finished).toHaveLength(1);
  const [record] = finished;
  if (record === undefined) {
    throw new Error('no finished line');
  }
  expect(fieldOf(record, 'level')).toBe(PINO_INFO_LEVEL);
  expect(fieldOf(record, 'component')).toBe('lookup');
  expect(typeof fieldOf(record, 'durationMs')).toBe('number');
  expect(Object.keys(record)).toEqual(expect.arrayContaining(LOG_ENVELOPE_KEYS));
  return Object.fromEntries(
    Object.entries(record).filter(([key]) => !LOG_ENVELOPE_KEYS.includes(key)),
  );
}

const NO_MATCH_TEXT_BOTH_LISTS = [
  'The Census Geocoder found no match for that address in its current or 2020 Census address lists.',
  'Two things usually help:',
  '  1. Re-enter it with the city, state, and ZIP code, e.g. 200 W Washington St, Indianapolis, IN 46204.',
  "  2. Use a neighbor's house number on your side of the same block, or the nearest intersection,",
  '     e.g. W Washington St & N Capitol Ave, Indianapolis, IN 46204. Check the districts it shows:',
  '     a street can be a district boundary, so an intersection can land on the other side.',
  'PO boxes do not match; use the street address.',
  '',
].join('\n');

describe('AC7: the no-match message suggests what actually helps', () => {
  const bothLists = renderMissText({
    kind: 'no-match',
    benchmarksTried: ['current', 'census2020'],
  });

  it('is exactly the approved text when both address lists were searched', () => {
    expect(bothLists).toBe(NO_MATCH_TEXT_BOTH_LISTS);
  });

  it('names only the current list when only it was searched, and is otherwise identical', () => {
    const onlyCurrent = renderMissText({ kind: 'no-match', benchmarksTried: ['current'] });
    const [firstLine, ...rest] = onlyCurrent.split('\n');
    expect(firstLine).toBe(
      'The Census Geocoder found no match for that address in its current address list.',
    );
    expect(rest).toEqual(NO_MATCH_TEXT_BOTH_LISTS.split('\n').slice(1));
  });

  it('suggests re-entering the address with the city, state and ZIP code first', () => {
    expect(bothLists).toContain('Re-enter it with the city, state, and ZIP code');
    expect(bothLists.indexOf('1. Re-enter')).toBeLessThan(bothLists.indexOf('2. '));
  });

  it("offers a neighbor's house number before the nearest intersection, and cautions about the intersection", () => {
    const neighbor = bothLists.indexOf("neighbor's house number");
    const intersection = bothLists.indexOf('nearest intersection');
    const exampleIntersection = bothLists.indexOf(NO_MATCH_EXAMPLE_INTERSECTION);
    const caution = bothLists.indexOf('a street can be a district boundary');
    expect(neighbor).toBeGreaterThan(-1);
    expect(neighbor).toBeLessThan(intersection);
    expect(intersection).toBeLessThan(exampleIntersection);
    expect(exampleIntersection).toBeLessThan(caution);
    expect(bothLists).toContain('an intersection can land on the other side');
    expect(bothLists).toContain('Check the districts it shows');
  });

  it('no longer blames very new addresses, in the headline or anywhere', () => {
    for (const benchmarksTried of [['current'], ['current', 'census2020']] as const) {
      const text = renderMissText({ kind: 'no-match', benchmarksTried }).toLowerCase();
      const [headline = ''] = text.split('\n');
      expect(headline).not.toContain('new');
      for (const stale of ['very new', 'new address', 'newly', 'recently', 'new construction']) {
        expect(text).not.toContain(stale);
      }
    }
  });

  it('keeps the PO box line last', () => {
    expect(bothLists.trimEnd().split('\n').at(-1)).toBe(
      'PO boxes do not match; use the street address.',
    );
  });

  it('is the same text whatever was typed: nothing in it comes from the resident', () => {
    expect(renderMissText({ kind: 'no-match', benchmarksTried: ['current', 'census2020'] })).toBe(
      bothLists,
    );
  });
});

describe('miss texts and documents (AC2): the fallback note appears exactly when the 2020 list placed the address', () => {
  const MISSES: ReadonlyArray<ResolutionMiss> = [
    { kind: 'ambiguous', matchCount: 3, benchmark: 'current' },
    { kind: 'ambiguous', matchCount: 3, benchmark: 'census2020' },
    { kind: 'outside-indiana', stateFips: '39', benchmark: 'current' },
    { kind: 'outside-indiana', stateFips: '39', benchmark: 'census2020' },
    { kind: 'layer-missing', seat: 'stateSenate', presentLayerKeys: ['x'], benchmark: 'current' },
    { kind: 'layer-missing', seat: 'stateSenate', presentLayerKeys: [], benchmark: 'census2020' },
    {
      kind: 'placeholder-district',
      seat: 'stateHouse',
      censusGeoid: '18ZZZ',
      benchmark: 'current',
    },
    {
      kind: 'placeholder-district',
      seat: 'congressional',
      censusGeoid: '18ZZ',
      benchmark: 'census2020',
    },
  ];

  it.each(MISSES)('$kind placed by the $benchmark list', (miss) => {
    const text = renderMissText(miss);
    const fromFallback = 'benchmark' in miss && miss.benchmark === 'census2020';
    expect(text.includes(FALLBACK_NOTE)).toBe(fromFallback);
    if (fromFallback) {
      expect(text.trimEnd().split('\n').at(-1)).toBe(FALLBACK_NOTE);
    }
    expect(scrubStreetAddresses(text)).toBe(text);
    expect(JSON.parse(renderMissJson(miss))).toEqual({
      outcome: miss.kind,
      ...Object.fromEntries(Object.entries(miss).filter(([key]) => key !== 'kind')),
    });
  });

  it('writes the design’s two example documents byte for byte', () => {
    expect(renderMissJson({ kind: 'no-match', benchmarksTried: ['current', 'census2020'] })).toBe(
      '{"outcome":"no-match","benchmarksTried":["current","census2020"]}\n',
    );
    expect(
      renderMissJson({
        kind: 'placeholder-district',
        seat: 'stateHouse',
        censusGeoid: '18ZZZ',
        benchmark: 'census2020',
      }),
    ).toBe(
      '{"outcome":"placeholder-district","seat":"stateHouse","censusGeoid":"18ZZZ","benchmark":"census2020"}\n',
    );
  });

  it('keeps each miss kind on the exit code M1-07 gave it, whichever list placed the address', () => {
    const codes = (benchmark: 'current' | 'census2020'): ReadonlyArray<LookupExitCode> =>
      [
        { kind: 'ambiguous', matchCount: 2, benchmark },
        { kind: 'outside-indiana', stateFips: '39', benchmark },
        { kind: 'placeholder-district', seat: 'stateHouse', censusGeoid: '18ZZZ', benchmark },
        { kind: 'layer-missing', seat: 'stateHouse', presentLayerKeys: [], benchmark },
      ].map((miss) => exitCodeForMiss(miss as ResolutionMiss));
    expect(codes('current')).toEqual([4, 5, 6, 7]);
    expect(codes('census2020')).toEqual([4, 5, 6, 7]);
    expect(exitCodeForMiss({ kind: 'no-match', benchmarksTried: ['current', 'census2020'] })).toBe(
      3,
    );
  });

  it('keeps every exit code M1-07 defined, with the same meaning', () => {
    expect({ ...LOOKUP_EXIT_CODES }).toEqual({
      resolved: 0,
      failure: 1,
      usage: 2,
      noMatch: 3,
      ambiguousMatch: 4,
      outsideIndiana: 5,
      placeholderDistrict: 6,
      layerMissing: 7,
      censusContractViolation: 8,
      districtReferenceData: 9,
      interrupted: 130,
    });
  });
});

/** One lookup that ends in a miss, and everything the command must say about it. */
interface MissRun {
  readonly name: string;
  readonly input: string;
  readonly routes: (recorded: CascadeRecordings) => CascadeRoutes;
  readonly exitCode: LookupExitCode;
  readonly requestKinds: ReadonlyArray<CascadeRequestKind>;
  /** The `--json` document and the log line's own fields. */
  readonly fields: (recorded: CascadeRecordings) => Readonly<Record<string, unknown>>;
  readonly stderrIncludes: string;
  readonly fromFallback: boolean;
}

function currentOnlyRoutes(derive: (recorded: CascadeRecordings) => unknown): MissRun['routes'] {
  return (recorded) => ({ currentGeographies: respondJson(derive(recorded)) });
}

const MISS_RUNS: ReadonlyArray<MissRun> = [
  {
    name: 'a miss on every benchmark, replayed from the invented address’s two recordings',
    input: NO_MATCH_FIXTURE.input,
    routes: () => ({
      currentGeographies: replayFetch({ directory: GEOCODER_FIXTURE_DIRECTORY }),
      fallbackLocations: replayFetch({ directory: GEOCODER_FIXTURE_DIRECTORY }),
    }),
    exitCode: LOOKUP_EXIT_CODES.noMatch,
    requestKinds: [CURRENT, LOCATIONS],
    fields: () => ({ outcome: 'no-match', benchmarksTried: ['current', 'census2020'] }),
    stderrIncludes: 'found no match for that address in its current or 2020 Census address lists',
    fromFallback: false,
  },
  {
    name: 'two Current matches',
    input: STATEHOUSE_FIXTURE.input,
    routes: currentOnlyRoutes((recorded) =>
      withMatches(recorded.statehouseCurrent, recorded.westOhioCurrent),
    ),
    exitCode: LOOKUP_EXIT_CODES.ambiguousMatch,
    requestKinds: [CURRENT],
    fields: () => ({ outcome: 'ambiguous', matchCount: 2, benchmark: 'current' }),
    stderrIncludes: 'matched 2 places',
    fromFallback: false,
  },
  {
    name: 'three matches in the 2020 list',
    input: STATEHOUSE_FIXTURE.input,
    routes: (recorded) =>
      statehouseGapRoutes(recorded, {
        fallbackLocations: respondJson(withLocationMatchCount(recorded.statehouseLocations, 3)),
      }),
    exitCode: LOOKUP_EXIT_CODES.ambiguousMatch,
    requestKinds: [CURRENT, LOCATIONS],
    fields: () => ({ outcome: 'ambiguous', matchCount: 3, benchmark: 'census2020' }),
    stderrIncludes: 'matched 3 places',
    fromFallback: true,
  },
  {
    name: 'a Current match outside Indiana',
    input: STATEHOUSE_FIXTURE.input,
    routes: currentOnlyRoutes((recorded) => withStateFips(recorded.statehouseCurrent, '39')),
    exitCode: LOOKUP_EXIT_CODES.outsideIndiana,
    requestKinds: [CURRENT],
    fields: () => ({ outcome: 'outside-indiana', stateFips: '39', benchmark: 'current' }),
    stderrIncludes: 'outside Indiana (Census state code 39)',
    fromFallback: false,
  },
  {
    name: 'a 2020 point outside Indiana',
    input: STATEHOUSE_FIXTURE.input,
    routes: (recorded) =>
      statehouseGapRoutes(recorded, {
        pointGeographies: respondJson(withStateFips(recorded.statehousePointGeographies, '39')),
      }),
    exitCode: LOOKUP_EXIT_CODES.outsideIndiana,
    requestKinds: [CURRENT, LOCATIONS, POINT],
    fields: () => ({ outcome: 'outside-indiana', stateFips: '39', benchmark: 'census2020' }),
    stderrIncludes: 'outside Indiana (Census state code 39)',
    fromFallback: true,
  },
  {
    name: 'a Current placeholder district',
    input: STATEHOUSE_FIXTURE.input,
    routes: currentOnlyRoutes((recorded) =>
      withPlaceholderFeature(recorded.statehouseCurrent, 'stateHouse'),
    ),
    exitCode: LOOKUP_EXIT_CODES.placeholderDistrict,
    requestKinds: [CURRENT],
    fields: () => ({
      outcome: 'placeholder-district',
      seat: 'stateHouse',
      censusGeoid: '18ZZZ',
      benchmark: 'current',
    }),
    stderrIncludes: 'GEOID 18ZZZ',
    fromFallback: false,
  },
  {
    name: 'a 2020 point with a placeholder state house district',
    input: STATEHOUSE_FIXTURE.input,
    routes: (recorded) =>
      statehouseGapRoutes(recorded, {
        pointGeographies: respondJson(
          withPlaceholderFeature(recorded.statehousePointGeographies, 'stateHouse'),
        ),
      }),
    exitCode: LOOKUP_EXIT_CODES.placeholderDistrict,
    requestKinds: [CURRENT, LOCATIONS, POINT],
    fields: () => ({
      outcome: 'placeholder-district',
      seat: 'stateHouse',
      censusGeoid: '18ZZZ',
      benchmark: 'census2020',
    }),
    stderrIncludes: 'GEOID 18ZZZ',
    fromFallback: true,
  },
  {
    name: 'a Current match with no state senate layer',
    input: STATEHOUSE_FIXTURE.input,
    routes: currentOnlyRoutes((recorded) =>
      withoutLayer(recorded.statehouseCurrent, 'stateSenate'),
    ),
    exitCode: LOOKUP_EXIT_CODES.layerMissing,
    requestKinds: [CURRENT],
    fields: (recorded) => ({
      outcome: 'layer-missing',
      seat: 'stateSenate',
      presentLayerKeys: Object.keys(
        withoutLayer(recorded.statehouseCurrent, 'stateSenate').result.addressMatches[0]
          ?.geographies ?? {},
      ).toSorted(),
      benchmark: 'current',
    }),
    stderrIncludes: 'did not return a state senate district',
    fromFallback: false,
  },
  {
    name: 'a 2020 point with no district layers at all',
    input: STATEHOUSE_FIXTURE.input,
    routes: (recorded) =>
      statehouseGapRoutes(recorded, {
        pointGeographies: respondJson({
          ...recorded.statehousePointGeographies,
          result: { ...recorded.statehousePointGeographies.result, geographies: {} },
        }),
      }),
    exitCode: LOOKUP_EXIT_CODES.layerMissing,
    requestKinds: [CURRENT, LOCATIONS, POINT],
    fields: () => ({
      outcome: 'layer-missing',
      seat: 'congressional',
      presentLayerKeys: [],
      benchmark: 'census2020',
    }),
    stderrIncludes: 'Layers received: (none)',
    fromFallback: true,
  },
];

describe('AC2, AC3, AC6: every miss reports its benchmark on stderr or in --json and in one log line', () => {
  it.each(MISS_RUNS)('text: $name', async (scenario) => {
    const run = await runCommand(scenario.routes(recordings), scenario.input);
    expect(run.code).toBe(scenario.exitCode);
    expect(run.routed.kinds()).toEqual(scenario.requestKinds);
    expect(run.output.stdout()).toBe('');
    expect(run.output.stderr()).toContain(scenario.stderrIncludes);
    expect(run.output.stderr().includes(FALLBACK_NOTE)).toBe(scenario.fromFallback);
    expect(finishedFields(run)).toEqual(scenario.fields(recordings));
    expect(commandLogRecords(run.output)).toHaveLength(1);
    expectNoLocationInAnyChannel(run);
  });

  it.each(MISS_RUNS)('--json: $name', async (scenario) => {
    const run = await runCommand(scenario.routes(recordings), scenario.input, { json: true });
    expect(run.code).toBe(scenario.exitCode);
    expect(run.output.stderr()).toBe('');
    expect(run.output.stdout().endsWith('\n')).toBe(true);
    expect(JSON.parse(run.output.stdout())).toEqual(scenario.fields(recordings));
    expect(run.output.stdout().trimEnd().split('\n')).toHaveLength(1);
    expect(finishedFields(run)).toEqual(scenario.fields(recordings));
    expectNoLocationInAnyChannel(run);
  });

  it('a miss everywhere writes exactly the approved guidance, with each public example once, and nothing else', async () => {
    const run = await runCommand(
      {
        currentGeographies: replayFetch({ directory: GEOCODER_FIXTURE_DIRECTORY }),
        fallbackLocations: replayFetch({ directory: GEOCODER_FIXTURE_DIRECTORY }),
      },
      NO_MATCH_FIXTURE.input,
    );
    expect(run.output.stderr()).toBe(NO_MATCH_TEXT_BOTH_LISTS);
    for (const example of NO_MATCH_GUIDANCE_EXAMPLES) {
      expect(run.output.stderr().split(example).length - 1).toBe(1);
    }
  });

  it('the Statehouse itself, missing everywhere, is reported with exactly the guidance: an echo would break equality', async () => {
    const run = await runCommand(
      statehouseGapRoutes(recordings, {
        fallbackLocations: respondJson(recordings.fallbackNoMatch),
      }),
      STATEHOUSE_FIXTURE.input,
    );
    expect(run.code).toBe(LOOKUP_EXIT_CODES.noMatch);
    expect(run.output.stderr()).toBe(NO_MATCH_TEXT_BOTH_LISTS);
    expect(run.output.stderr().split(STATEHOUSE_FIXTURE.input).length - 1).toBe(1);
    expect(finishedFields(run)).toEqual({
      outcome: 'no-match',
      benchmarksTried: ['current', 'census2020'],
    });
    expectNoLocationInAnyChannel(run);
  });

  it('a building that is not one of the guidance examples, missing everywhere, never appears in stderr, stdout or the log', async () => {
    const run = await runCommand(
      {
        currentGeographies: respondJson(recordings.currentNoMatch),
        fallbackLocations: respondJson(recordings.fallbackNoMatch),
      },
      WEST_OHIO_STREET_FIXTURE.input,
    );
    expect(run.code).toBe(LOOKUP_EXIT_CODES.noMatch);
    expect(run.output.stderr()).toBe(NO_MATCH_TEXT_BOTH_LISTS);
    const westOhio = [
      WEST_OHIO_STREET_FIXTURE.input,
      WEST_OHIO_STREET_FIXTURE.expected.matchedAddress,
      'ohio',
      '101 w',
    ];
    expect(
      findLeaks(
        {
          stdout: run.output.stdout(),
          stderr: withoutNoMatchGuidance(run.output.stderr()),
          log: logTextWithoutTimestamps(run.output),
        },
        westOhio,
      ),
    ).toEqual([]);
  });

  it('logs the three request endpoints of a fallback run without a query, in order', async () => {
    const scenario = MISS_RUNS.find(({ name }) => name === 'a 2020 point outside Indiana');
    if (scenario === undefined) {
      throw new Error('scenario not found');
    }
    const run = await runCommand(scenario.routes(recordings), scenario.input);
    const endpoints = logRecordsWithMessage(run.output, 'HTTP request completed').map((record) =>
      fieldOf(record, 'endpoint'),
    );
    expect(endpoints).toEqual([
      'GET https://geocoding.geo.census.gov/geocoder/geographies/onelineaddress',
      'GET https://geocoding.geo.census.gov/geocoder/locations/onelineaddress',
      'GET https://geocoding.geo.census.gov/geocoder/geographies/coordinates',
    ]);
  });
});

/** One way a request after Current's no-match can fail, and what the command must do about it. */
interface FailureRun {
  readonly name: string;
  readonly step: () => FetchStep;
  readonly exitCode: LookupExitCode;
  readonly code: string;
}

const FAILURE_RUNS: ReadonlyArray<FailureRun> = [
  {
    name: 'HTTP 503 twice',
    step: () =>
      inOrder(respondText('down', 503, 'text/plain'), respondText('down', 503, 'text/plain')),
    exitCode: LOOKUP_EXIT_CODES.failure,
    code: SHARED_ERROR_CODES.HTTP_RETRY_EXHAUSTED,
  },
  {
    name: 'a network failure twice',
    step: () => inOrder(failWithNetworkError(), failWithNetworkError()),
    exitCode: LOOKUP_EXIT_CODES.failure,
    code: SHARED_ERROR_CODES.HTTP_RETRY_EXHAUSTED,
  },
  {
    name: 'HTTP 400',
    step: () => respondJson({ errors: ['Invalid benchmark in request'], status: '400' }, 400),
    exitCode: LOOKUP_EXIT_CODES.failure,
    code: SHARED_ERROR_CODES.HTTP_STATUS,
  },
  {
    name: 'an HTML 200',
    step: () => respondText('<html>blocked</html>', 200, 'text/html'),
    exitCode: LOOKUP_EXIT_CODES.failure,
    code: SHARED_ERROR_CODES.HTTP_UNEXPECTED_MISS,
  },
  {
    name: 'a redirect',
    step: () => respondRedirect('https://geocoding.geo.census.gov/geocoder/elsewhere'),
    exitCode: LOOKUP_EXIT_CODES.failure,
    code: SHARED_ERROR_CODES.HTTP_UNEXPECTED_MISS,
  },
  {
    name: 'JSON of the wrong shape',
    step: () => respondJson({ result: 'nothing here' }),
    exitCode: LOOKUP_EXIT_CODES.censusContractViolation,
    code: SHARED_ERROR_CODES.HTTP_SCHEMA_MISMATCH,
  },
];

describe('AC1, AC5: a failed 2020 or point request is exit 1 or 8, never the resident’s no-match', () => {
  for (const [stage, routeKey, kinds] of [
    ['the 2020 list', 'fallbackLocations', [CURRENT, LOCATIONS]],
    ['the point request', 'pointGeographies', [CURRENT, LOCATIONS, POINT]],
  ] as const) {
    it.each(FAILURE_RUNS)(`${stage} answers with $name`, async (failure) => {
      const step = failure.step();
      const run = await runCommand(
        statehouseGapRoutes(
          recordings,
          routeKey === 'fallbackLocations'
            ? { fallbackLocations: step }
            : { pointGeographies: step },
        ),
        STATEHOUSE_FIXTURE.input,
      );
      expect(run.code).toBe(failure.exitCode);
      expect(run.code).not.toBe(LOOKUP_EXIT_CODES.noMatch);
      expect(run.routed.kinds().slice(0, kinds.length)).toEqual(kinds);
      expect(run.output.stdout()).toBe('');
      const stderrLines = run.output.stderr().trimEnd().split('\n');
      expect(stderrLines).toHaveLength(1);
      expect(stderrLines[0]).toMatch(new RegExp(`^lookup failed \\(${failure.code}\\): `));
      expect(logRecordsWithMessage(run.output, LOOKUP_FINISHED_MESSAGE)).toHaveLength(0);
      const failed = logRecordsWithMessage(run.output, LOOKUP_FAILED_MESSAGE);
      expect(failed).toHaveLength(1);
      const [failedRecord] = failed;
      expect(fieldOf(failedRecord ?? {}, 'level')).toBe(PINO_ERROR_LEVEL);
      expect(fieldOf(failedRecord ?? {}, 'outcome')).toBe('failed');
      expect((fieldOf(failedRecord ?? {}, 'err') as { code?: string } | undefined)?.code).toBe(
        failure.code,
      );
      expectNoLocationInAnyChannel(run);
    });
  }

  it('Ctrl-C while the 2020 list is being asked exits 130, not 3', async () => {
    const routed = routedFetch(
      statehouseGapRoutes(recordings, { fallbackLocations: hangUntilAborted() }),
    );
    const harness = createLookupCommandHarness({
      fetch: routed.fetch,
      db: untouchableDatabase(),
      now: FIXED_NOW,
    });
    const controller = new AbortController();
    const pending = runLookupCommand(
      harness.dependencies,
      argumentsFor(STATEHOUSE_FIXTURE.input),
      controller.signal,
    );
    controller.abort(new Error('SIGINT'));
    expect(await pending).toBe(LOOKUP_EXIT_CODES.interrupted);
    expect(routed.kinds()).not.toContain(POINT);
    expect(harness.output.stdout()).toBe('');
  });

  it('a contradiction in the point answer is exit 8 with the Census contract error logged once', async () => {
    const run = await runCommand(
      statehouseGapRoutes(recordings, {
        pointGeographies: respondJson({
          ...recordings.statehousePointGeographies,
          result: {
            ...recordings.statehousePointGeographies.result,
            geographies: Object.fromEntries(
              Object.entries(recordings.statehousePointGeographies.result.geographies).map(
                ([layer, features]) => [layer, [...features, ...features]],
              ),
            ),
          },
        }),
      }),
      STATEHOUSE_FIXTURE.input,
    );
    expect(run.code).toBe(LOOKUP_EXIT_CODES.censusContractViolation);
    const failed = logRecordsWithMessage(run.output, LOOKUP_FAILED_MESSAGE);
    expect(failed).toHaveLength(1);
    expect((fieldOf(failed[0] ?? {}, 'err') as { code?: string } | undefined)?.code).toBe(
      GEO_ERROR_CODES.GEO_CENSUS_CONTRACT_VIOLATION,
    );
    expectNoLocationInAnyChannel(run);
  });
});

describe('AC3: hostile answers that echo the location never put it on stdout, stderr or in a log', () => {
  const echoOf = (url: URL): string => url.search;

  const HOSTILE_POINT_ANSWERS: ReadonlyArray<readonly [string, () => FetchStep]> = [
    [
      'an HTML 200 that echoes the point',
      () =>
        respondFromUrl((url) => ({
          status: 200,
          body: `<html><body>blocked ${echoOf(url)}</body></html>`,
          contentType: 'text/html',
        })),
    ],
    [
      'a 503 whose body echoes the point, twice',
      () =>
        inOrder(
          respondFromUrl((url) => ({ status: 503, body: echoOf(url), contentType: 'text/plain' })),
          respondFromUrl((url) => ({ status: 503, body: echoOf(url), contentType: 'text/plain' })),
        ),
    ],
    [
      'a 400 whose JSON body echoes the point',
      () =>
        respondFromUrl((url) => ({
          status: 400,
          body: JSON.stringify({ errors: [echoOf(url)], status: '400' }),
          contentType: 'application/json',
        })),
    ],
    [
      'a redirect whose Location echoes the point in its query',
      () => (url, init) =>
        respondRaw({
          status: 302,
          body: null,
          headers: { location: `${url.origin}${url.pathname}${url.search}` },
        })(url, init),
    ],
    [
      'a redirect whose Location echoes the point in its fragment',
      () => (url, init) =>
        respondRaw({
          status: 302,
          body: null,
          headers: { location: `${url.origin}${url.pathname}#${url.search.slice(1)}` },
        })(url, init),
    ],
    [
      'JSON of the wrong shape that echoes the point',
      () =>
        respondFromUrl((url) => ({
          status: 200,
          body: JSON.stringify({
            result: { geographies: 'x', input: { echo: echoOf(url) } },
          }),
          contentType: 'application/json',
        })),
    ],
  ];

  it.each(HOSTILE_POINT_ANSWERS)('the point request answers with %s', async (_name, step) => {
    const run = await runCommand(
      statehouseGapRoutes(recordings, { pointGeographies: step() }),
      STATEHOUSE_FIXTURE.input,
    );
    expect(run.code).not.toBe(LOOKUP_EXIT_CODES.resolved);
    expect(run.code).not.toBe(LOOKUP_EXIT_CODES.noMatch);
    expectNoLocationInAnyChannel(run);
  });

  it.each([
    [
      'an HTML 200 that echoes the address',
      () =>
        respondFromUrl((url) => ({
          status: 200,
          body: `<html><body>blocked ${echoOf(url)} ${STATEHOUSE_FIXTURE.input}</body></html>`,
          contentType: 'text/html',
        })),
    ],
    [
      'a redirect whose Location echoes the address in its query',
      () => (url: URL, init: RequestInit) =>
        respondRaw({
          status: 302,
          body: null,
          headers: { location: `${url.origin}${url.pathname}${url.search}` },
        })(url, init),
    ],
    [
      'a 503 whose body echoes the address, twice',
      () =>
        inOrder(
          respondFromUrl((url) => ({ status: 503, body: echoOf(url), contentType: 'text/plain' })),
          respondFromUrl((url) => ({ status: 503, body: echoOf(url), contentType: 'text/plain' })),
        ),
    ],
    [
      'JSON of the wrong shape that echoes the address',
      () =>
        respondFromUrl((url) => ({
          status: 200,
          body: JSON.stringify({
            result: { addressMatches: [{ matchedAddress: 42, echo: echoOf(url) }] },
          }),
          contentType: 'application/json',
        })),
    ],
  ])('the 2020 list answers with %s', async (_name, step) => {
    const run = await runCommand(
      statehouseGapRoutes(recordings, { fallbackLocations: step() }),
      STATEHOUSE_FIXTURE.input,
    );
    expect(run.code).not.toBe(LOOKUP_EXIT_CODES.resolved);
    expect(run.code).not.toBe(LOOKUP_EXIT_CODES.noMatch);
    expectNoLocationInAnyChannel(run);
  });

  it('a transport failure shaped like undici’s (host and port, never the URL) on every attempt leaks nothing', async () => {
    for (const stage of ['fallbackLocations', 'pointGeographies'] as const) {
      const step = inOrder(failWithNetworkError(), failWithNetworkError());
      const run = await runCommand(
        statehouseGapRoutes(
          recordings,
          stage === 'fallbackLocations' ? { fallbackLocations: step } : { pointGeographies: step },
        ),
        STATEHOUSE_FIXTURE.input,
      );
      expect(run.code).toBe(LOOKUP_EXIT_CODES.failure);
      expectNoLocationInAnyChannel(run);
    }
  });

  it('prints one line for a failure: only the first line of a multi-line error message reaches stderr', async () => {
    // The query in this message is withheld by the shared client before the error leaves it (M1-15; the
    // test below covers every channel). What this pins is that the terminal gets the first line only.
    const run = await runCommand(
      statehouseGapRoutes(recordings, {
        pointGeographies: (url) =>
          Promise.reject(new Error(`proxy refused the request\nfor ${url.search}`)),
      }),
      STATEHOUSE_FIXTURE.input,
    );
    expect(run.code).toBe(LOOKUP_EXIT_CODES.failure);
    expect(run.output.stderr()).toBe('lookup failed: proxy refused the request\n');
    expect(
      findLeaks({ stderr: run.output.stderr(), stdout: run.output.stdout() }, [
        ...pointLeakFragments(recordings.statehousePoint),
        ...LOCATION_REQUEST_FRAGMENTS,
      ]),
    ).toEqual([]);
  });

  it.todo(
    'KNOWN RESIDUAL (M1-12 AC6, design §5.1): a non-JSON 2xx/3xx body from the point or locations request leaves meta.bodySha256, a digest of a body that may echo the location, in the failure log line',
  );
  it('a transport whose error message embeds the request URL leaks nothing to stdout, stderr or the log', async () => {
    // Formerly a known residual (design M1-14 §5.1 item 8). Real undici names the host and port only;
    // this transport does what a proxy might, and the shared client withholds the query (M1-15).
    const networkFailureEmbeddingUrl: FetchStep = (url) =>
      Promise.reject(
        new TypeError('fetch failed', {
          cause: Object.assign(new Error(`connect ECONNREFUSED via proxy ${url.href}`), {
            code: 'ECONNREFUSED',
          }),
        }),
      );
    const unknownFailureEmbeddingUrl: FetchStep = (url) =>
      Promise.reject(new Error(`proxy refused the request\nfor ${url.href}`));
    const transports = [
      [
        'network-shaped, on every attempt',
        () => inOrder(networkFailureEmbeddingUrl, networkFailureEmbeddingUrl),
      ],
      ['unknown-shaped', () => unknownFailureEmbeddingUrl],
    ] as const;
    for (const stage of ['fallbackLocations', 'pointGeographies'] as const) {
      for (const [_shape, transport] of transports) {
        const step = transport();
        const run = await runCommand(
          statehouseGapRoutes(
            recordings,
            stage === 'fallbackLocations'
              ? { fallbackLocations: step }
              : { pointGeographies: step },
          ),
          STATEHOUSE_FIXTURE.input,
        );
        expect(run.code).toBe(LOOKUP_EXIT_CODES.failure);
        expectNoLocationInAnyChannel(run);
      }
    }
  });
});

/**
 * The example exemption: scans of the rendered guidance remove `NO_MATCH_GUIDANCE_EXAMPLES` first,
 * because the guidance prints two public examples. These tests prove it is exactly that wide.
 * Command-level stderr scans do not use it: they remove the whole guidance as printed
 * (`withoutNoMatchGuidance`), which closes the blind spot shown below.
 */
describe('the stderr exemption for the guidance examples is exactly the two public strings', () => {
  const NEAR_MISSES: ReadonlyArray<readonly [string, string, string]> = [
    ['lower case', NO_MATCH_EXAMPLE_ADDRESS.toLowerCase(), 'washington'],
    [
      'upper case, the Census’s matched form',
      STATEHOUSE_FIXTURE.expected.matchedAddress,
      'WASHINGTON',
    ],
    ['a prefix without city and ZIP', '200 W Washington St', 'Washington'],
    ['another ZIP', '200 W Washington St, Indianapolis, IN 46205', 'Washington'],
    ['another building', WEST_OHIO_STREET_FIXTURE.input, 'Ohio'],
    [
      'the intersection with "and"',
      'W Washington St and N Capitol Ave, Indianapolis, IN 46204',
      'Capitol',
    ],
    [
      'the intersection without its ZIP',
      'W Washington St & N Capitol Ave, Indianapolis, IN',
      'Capitol',
    ],
  ];

  it('is two strings, both the Statehouse’s, frozen so a test cannot widen it', () => {
    expect([...NO_MATCH_GUIDANCE_EXAMPLES]).toEqual([
      '200 W Washington St, Indianapolis, IN 46204',
      'W Washington St & N Capitol Ave, Indianapolis, IN 46204',
    ]);
    expect(NO_MATCH_EXAMPLE_ADDRESS).toBe(STATEHOUSE_FIXTURE.input);
    expect(Object.isFrozen(NO_MATCH_GUIDANCE_EXAMPLES)).toBe(true);
    expect(() => (NO_MATCH_GUIDANCE_EXAMPLES as string[]).push('101 W Ohio St')).toThrow(TypeError);
  });

  it('removes every occurrence of each example and nothing around it', () => {
    for (const example of NO_MATCH_GUIDANCE_EXAMPLES) {
      expect(withoutGuidanceExamples(`before ${example} middle ${example} after`)).toBe(
        'before  middle  after',
      );
    }
    expect(withoutGuidanceExamples('nothing to remove')).toBe('nothing to remove');
  });

  it.each(NEAR_MISSES)('does not remove %s: %s', (_name, nearMiss, fragment) => {
    expect(withoutGuidanceExamples(`prefix ${nearMiss} suffix`)).toBe(`prefix ${nearMiss} suffix`);
    expect(
      findForbiddenFragments(withoutGuidanceExamples(`prefix ${nearMiss} suffix`), [fragment]),
    ).toEqual([fragment]);
  });

  it('removes an example only as a whole: an address that merely starts with one keeps its tail', () => {
    expect(withoutGuidanceExamples(`${NO_MATCH_EXAMPLE_ADDRESS}, Apt 5B`)).toBe(', Apt 5B');
  });

  it('still catches another building’s address appended to the real guidance, wherever it sits', () => {
    const leaky = [
      `${NO_MATCH_TEXT_BOTH_LISTS}lookup failed: ${WEST_OHIO_STREET_FIXTURE.input}\n`,
      `${WEST_OHIO_STREET_FIXTURE.expected.matchedAddress}\n${NO_MATCH_TEXT_BOTH_LISTS}`,
      NO_MATCH_TEXT_BOTH_LISTS.replace(
        'PO boxes',
        `Did you mean ${WEST_OHIO_STREET_FIXTURE.input}? PO boxes`,
      ),
    ];
    for (const stderr of leaky) {
      expect(
        findForbiddenFragments(withoutGuidanceExamples(stderr), [
          WEST_OHIO_STREET_FIXTURE.input,
          WEST_OHIO_STREET_FIXTURE.expected.matchedAddress,
          'ohio',
        ]).length,
      ).toBeGreaterThan(0);
    }
  });

  it('still catches the Statehouse in the Census’s matched form, which is not the guidance example', () => {
    const stderr = `${NO_MATCH_TEXT_BOTH_LISTS}Census matched ${STATEHOUSE_FIXTURE.expected.matchedAddress}\n`;
    expect(
      findForbiddenFragments(withoutGuidanceExamples(stderr), STATEHOUSE_ADDRESS_FRAGMENTS).length,
    ).toBeGreaterThan(0);
  });

  it('is blind to an echo of the Statehouse in the example’s exact form: exact equality is what catches it', () => {
    const echoing = `${NO_MATCH_TEXT_BOTH_LISTS}${STATEHOUSE_FIXTURE.input}\n`;
    expect(
      findForbiddenFragments(withoutGuidanceExamples(echoing), STATEHOUSE_ADDRESS_FRAGMENTS),
    ).toEqual([]);
    expect(echoing).not.toBe(
      renderMissText({ kind: 'no-match', benchmarksTried: ['current', 'census2020'] }),
    );
    expect(echoing.split(STATEHOUSE_FIXTURE.input).length - 1).toBe(2);
  });

  it('the no-match text is the only miss text that holds anything address-shaped, and only at the two examples', () => {
    const noMatch = renderMissText({
      kind: 'no-match',
      benchmarksTried: ['current', 'census2020'],
    });
    expect(scrubStreetAddresses(noMatch)).not.toBe(noMatch);
    expect(scrubStreetAddresses(withoutGuidanceExamples(noMatch))).toBe(
      withoutGuidanceExamples(noMatch),
    );
    for (const benchmark of ['current', 'census2020'] as const) {
      for (const miss of [
        { kind: 'ambiguous', matchCount: 2, benchmark },
        { kind: 'outside-indiana', stateFips: '39', benchmark },
        { kind: 'layer-missing', seat: 'stateHouse', presentLayerKeys: ['a'], benchmark },
        { kind: 'placeholder-district', seat: 'stateHouse', censusGeoid: '18ZZZ', benchmark },
      ] as const) {
        const text = renderMissText(miss);
        expect(scrubStreetAddresses(text)).toBe(text);
        for (const example of NO_MATCH_GUIDANCE_EXAMPLES) {
          expect(text).not.toContain(example);
        }
      }
    }
  });

  it('is the only place the stderr scans make an exception: stdout and the log are scanned whole', async () => {
    const run = await runCommand(
      statehouseGapRoutes(recordings, {
        fallbackLocations: respondJson(recordings.fallbackNoMatch),
      }),
      STATEHOUSE_FIXTURE.input,
    );
    expect(findForbiddenFragments(run.output.stdout(), STATEHOUSE_ADDRESS_FRAGMENTS)).toEqual([]);
    expect(
      findForbiddenFragments(logTextWithoutTimestamps(run.output), STATEHOUSE_ADDRESS_FRAGMENTS),
    ).toEqual([]);
  });
});

/** A synthetic roster: four districts and five people who do not exist. */
function syntheticLookup(resolution: DistrictResolution): AddressLookup {
  const summary = (
    id: string,
    code: string,
    name: string,
    level: DistrictSummary['level'],
    chamber: DistrictSummary['chamber'],
    number: number | null,
    censusGeoid: string | null,
  ): DistrictSummary => ({ id, code, name, level, chamber, number, censusGeoid, cycle: '2022' });
  const districts = {
    congressional: summary(
      'd1',
      'IN-CD-07',
      "Indiana's 7th congressional district",
      'federal',
      'house',
      7,
      '1807',
    ),
    usSenate: summary(
      'd2',
      'IN-US-SEN',
      "Indiana's U.S. Senate seats",
      'federal',
      'senate',
      null,
      null,
    ),
    stateSenate: summary(
      'd3',
      'IN-SD-46',
      'Indiana Senate District 46',
      'state',
      'senate',
      46,
      '18046',
    ),
    stateHouse: summary(
      'd4',
      'IN-HD-97',
      'Indiana House District 97',
      'state',
      'house',
      97,
      '18097',
    ),
  } as const;
  const person = (
    seat: DistrictSeat,
    index: number,
    level: CurrentLegislator['level'],
    chamber: CurrentLegislator['chamber'],
  ): CurrentLegislator => ({
    legislatorId: `synthetic-${seat}-${index}`,
    slug: `synthetic-${seat}-${index}`,
    displayName: `Synthetic ${seat} ${index}`,
    party: 'Independent',
    level,
    chamber,
    termStartOn: '2025-01-03',
    termEndOn: null,
  });
  const legislatorsByDistrictId = new Map<string, ReadonlyArray<CurrentLegislator>>([
    ['d1', [person('congressional', 1, 'federal', 'house')]],
    [
      'd2',
      [person('usSenate', 1, 'federal', 'senate'), person('usSenate', 2, 'federal', 'senate')],
    ],
    ['d3', [person('stateSenate', 1, 'state', 'senate')]],
    ['d4', [person('stateHouse', 1, 'state', 'house')]],
  ]);
  return {
    resolution,
    legislators: assembleLegislatorLookup({
      districts,
      legislatorsByDistrictId,
      asOfDate: '2026-10-03',
      cycle: '2022',
    }),
  };
}

async function resolutionOver(routes: CascadeRoutes): Promise<DistrictResolution> {
  const http = createHttpClient({
    fetch: routedFetch(routes).fetch,
    clock: instantClock(FIXED_NOW),
  });
  const outcome = await resolveDistrictsForAddress(http, addressInputOf(STATEHOUSE_FIXTURE.input));
  if (!outcome.ok) {
    throw new Error(`expected a resolution, got ${outcome.error.kind}`);
  }
  return outcome.value;
}

describe('AC2: the stdout confirmation line and the --json document say which address list matched', () => {
  const MATCHED = STATEHOUSE_FIXTURE.expected.matchedAddress;
  const COORDINATE_KEY = /coord|point|latitude|longitude|^(x|y|lat|lng|lon)$/i;

  function keysAtAnyDepth(value: unknown): ReadonlyArray<string> {
    if (Array.isArray(value)) {
      return value.flatMap(keysAtAnyDepth);
    }
    if (typeof value === 'object' && value !== null) {
      return Object.entries(value).flatMap(([key, child]) => [key, ...keysAtAnyDepth(child)]);
    }
    return [];
  }

  it('a Current match opens with the current address list and no explanation', async () => {
    const resolution = await resolutionOver({
      currentGeographies: respondJson(recordings.statehouseCurrent),
    });
    const text = renderLookupReportText({
      lookup: syntheticLookup(resolution),
      activityByLegislatorId: new Map(),
    });
    const lines = text.split('\n');
    expect(lines[0]).toBe(`Census matched (current address list): ${MATCHED}`);
    expect(lines[1]).toBe('  Not your address? Re-run with the street, city, and ZIP code.');
    expect(lines[2]).toBe('');
    expect(text).not.toContain('2020');
  });

  it('a 2020 match opens with the 2020 Census address list and explains where its districts came from', async () => {
    const resolution = await resolutionOver(statehouseGapRoutes(recordings));
    const text = renderLookupReportText({
      lookup: syntheticLookup(resolution),
      activityByLegislatorId: new Map(),
    });
    const lines = text.split('\n');
    expect(lines.slice(0, 5)).toEqual([
      `Census matched (2020 Census address list): ${MATCHED}`,
      '  The current Census address list has no match for this address. Its location comes from the',
      '  2020 list; its districts come from the current maps.',
      '  Not your address? Re-run with the street, city, and ZIP code.',
      '',
    ]);
  });

  it.each(['current', 'census2020'] as const)(
    'prints the matched address exactly once and never the word benchmark (%s)',
    async (benchmark) => {
      const resolution = await resolutionOver(
        benchmark === 'current'
          ? { currentGeographies: respondJson(recordings.statehouseCurrent) }
          : statehouseGapRoutes(recordings),
      );
      const text = renderLookupReportText({
        lookup: syntheticLookup(resolution),
        activityByLegislatorId: new Map(),
      });
      expect(text.split(MATCHED).length - 1).toBe(1);
      expect(text.toLowerCase()).not.toContain('benchmark');
      expect(
        findLeaks({ text }, [
          ...pointLeakFragments(recordings.statehousePoint),
          ...LOCATION_REQUEST_FRAGMENTS,
        ]),
      ).toEqual([]);
    },
  );

  it.each(['current', 'census2020'] as const)(
    'the --json document carries benchmark right after matchedAddress, and no key that could hold a point (%s)',
    async (benchmark) => {
      const resolution = await resolutionOver(
        benchmark === 'current'
          ? { currentGeographies: respondJson(recordings.statehouseCurrent) }
          : statehouseGapRoutes(recordings),
      );
      const json = renderLookupReportJson({
        lookup: syntheticLookup(resolution),
        activityByLegislatorId: new Map(),
      });
      const document: unknown = JSON.parse(json);
      expect(document).toMatchObject({ outcome: 'resolved', matchedAddress: MATCHED, benchmark });
      const keys = Object.keys(document as Record<string, unknown>);
      expect(keys[keys.indexOf('matchedAddress') + 1]).toBe('benchmark');
      expect(json.split(MATCHED).length - 1).toBe(1);
      expect(keysAtAnyDepth(document).filter((key) => COORDINATE_KEY.test(key))).toEqual([]);
      expect(
        findLeaks({ json }, [
          ...pointLeakFragments(recordings.statehousePoint),
          ...LOCATION_REQUEST_FRAGMENTS,
        ]),
      ).toEqual([]);
    },
  );

  it('inspecting a resolution shows placeholders only: no point and no matched address', async () => {
    const resolution = await resolutionOver(statehouseGapRoutes(recordings));
    const rendered = [
      JSON.stringify(resolution),
      inspect(resolution, { depth: 10 }),
      `${resolution.matchedAddress}`,
    ].join('\n');
    expect(
      findLeaks({ rendered }, [
        ...pointLeakFragments(recordings.statehousePoint),
        ...STATEHOUSE_ADDRESS_FRAGMENTS,
      ]),
    ).toEqual([]);
  });
});
