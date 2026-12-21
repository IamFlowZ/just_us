import {
  EnvValidationError,
  HttpAbortedError,
  type HttpClient,
  HttpRetryExhaustedError,
  HttpSchemaMismatchError,
  HttpStatusError,
  replayFetch,
  unwrapOrThrow,
} from '@just-us/shared';
import { beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { parseAddressInput } from '../address-input.js';
import type { ResolutionMiss } from '../districts/resolve-districts.js';
import { RESOLUTION_MISS_KINDS } from '../districts/resolve-districts.js';
import {
  CensusGeographyContractError,
  DistrictReferenceError,
  LookupInterruptedError,
} from '../errors.js';
import {
  type FetchStep,
  hangUntilAborted,
  respondJson,
  respondText,
  scriptedFetch,
} from '../testing/fake-fetch.js';
import {
  NO_MATCH_FIXTURE,
  STATEHOUSE_FIXTURE,
  WEST_OHIO_STREET_FIXTURE,
} from '../testing/geocoder-fixture-addresses.js';
import {
  currentGapFetch,
  GEOCODER_FIXTURE_DIRECTORY,
  loadRecordedGeocoderBody,
  loadRecordedLocationsBody,
  type RawGeocoderBody,
  type RawLocationsBody,
  type RawPointGeographiesBody,
  withCongressionalOrdinal,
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
  type LookupCommandHarness,
  logRecordsWithMessage,
  type SafetyNetChange,
  withoutGuidanceExamples,
  withoutNoMatchGuidance,
} from '../testing/lookup-command-harness.js';
import { untouchableDatabase } from '../testing/untouchable-database.js';
import type { LookupArguments } from './lookup-arguments.js';
import { exitCodeForError, exitCodeForMiss, LOOKUP_EXIT_CODES } from './lookup-exit-codes.js';
import { renderMissJson, renderMissText } from './render-lookup-report.js';
import {
  LOOKUP_FAILED_MESSAGE,
  LOOKUP_FINISHED_MESSAGE,
  type LookupCommandDependencies,
  runLookupCommand,
} from './run-lookup-command.js';

const FIXED_NOW = Date.parse('2026-09-27T15:00:00Z');
const INFO_LEVEL = 30;
const ERROR_LEVEL = 50;
const STATEHOUSE_FORBIDDEN = [
  STATEHOUSE_FIXTURE.input,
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

function harnessServing(steps: ReadonlyArray<FetchStep>): LookupCommandHarness {
  return createLookupCommandHarness({
    fetch: scriptedFetch(steps).fetch,
    db: untouchableDatabase(),
    now: FIXED_NOW,
  });
}

function outcomeRecords(
  harness: LookupCommandHarness,
): ReadonlyArray<Readonly<Record<string, unknown>>> {
  return commandLogRecords(harness.output);
}

/** What the leak scans find in a run, per channel. */
interface RunLeaks {
  readonly log: ReadonlyArray<string>;
  readonly stderr: ReadonlyArray<string>;
  readonly logKeys: ReadonlyArray<string>;
  readonly safetyNet: ReadonlyArray<SafetyNetChange>;
}

/**
 * The leak scans. stderr's only exempt text is the whole no-match guidance as printed, which quotes
 * the Statehouse; an echo of the input anywhere else in stderr is found.
 */
function findRunLeaks(harness: LookupCommandHarness, forbidden: ReadonlyArray<string>): RunLeaks {
  return {
    log: findForbiddenFragments(harness.output.rawLog(), forbidden),
    stderr: findForbiddenFragments(withoutNoMatchGuidance(harness.output.stderr()), forbidden),
    logKeys: findLocationLogKeys(harness.output.logRecords()),
    safetyNet: findSafetyNetChanges(harness.output.logLines()),
  };
}

function expectNoLeak(harness: LookupCommandHarness, forbidden: ReadonlyArray<string>): void {
  expect(findRunLeaks(harness, forbidden)).toEqual({
    log: [],
    stderr: [],
    logKeys: [],
    safetyNet: [],
  });
}

let statehouse: RawGeocoderBody;
let westOhio: RawGeocoderBody;
let currentNoMatch: RawGeocoderBody;
let statehouseIn2020: RawLocationsBody;
let noMatchIn2020: RawLocationsBody;

beforeAll(async () => {
  statehouse = await loadRecordedGeocoderBody(STATEHOUSE_FIXTURE.input);
  westOhio = await loadRecordedGeocoderBody(WEST_OHIO_STREET_FIXTURE.input);
  currentNoMatch = await loadRecordedGeocoderBody(NO_MATCH_FIXTURE.input);
  statehouseIn2020 = await loadRecordedLocationsBody(STATEHOUSE_FIXTURE.input, 'census2020');
  noMatchIn2020 = await loadRecordedLocationsBody(NO_MATCH_FIXTURE.input, 'census2020');
});

describe('runLookupCommand on a miss: the database is never touched', () => {
  it('exits 3 for the recorded no-match, explains on stderr, and logs one info line', async () => {
    const harness = createLookupCommandHarness({
      fetch: replayFetch({ directory: GEOCODER_FIXTURE_DIRECTORY }),
      db: untouchableDatabase(),
      now: FIXED_NOW,
    });
    const exitCode = await runLookupCommand(
      harness.dependencies,
      argumentsFor(NO_MATCH_FIXTURE.input),
    );
    expect(exitCode).toBe(LOOKUP_EXIT_CODES.noMatch);
    expect(harness.output.stdout()).toBe('');
    expect(harness.output.stderr()).toBe(
      renderMissText({ kind: 'no-match', benchmarksTried: ['current', 'census2020'] }),
    );
    expect(outcomeRecords(harness)).toEqual([
      {
        level: INFO_LEVEL,
        time: expect.any(String),
        component: 'lookup',
        outcome: 'no-match',
        benchmarksTried: ['current', 'census2020'],
        durationMs: 0,
        msg: LOOKUP_FINISHED_MESSAGE,
      },
    ]);
    expectNoLeak(harness, [
      NO_MATCH_FIXTURE.input,
      'nonexistent',
      'fixture way',
      '46204',
      'address=',
    ]);
  });

  it.each([
    [
      'ambiguous',
      () => withMatches(statehouse, westOhio),
      LOOKUP_EXIT_CODES.ambiguousMatch,
      { matchCount: 2, benchmark: 'current' },
    ],
    [
      'outside-indiana',
      () => withStateFips(statehouse, '39'),
      LOOKUP_EXIT_CODES.outsideIndiana,
      { stateFips: '39', benchmark: 'current' },
    ],
    [
      'placeholder-district',
      () => withPlaceholderFeature(statehouse, 'stateHouse'),
      LOOKUP_EXIT_CODES.placeholderDistrict,
      { seat: 'stateHouse', censusGeoid: '18ZZZ', benchmark: 'current' },
    ],
    [
      'layer-missing',
      () => withoutLayer(statehouse, 'stateSenate'),
      LOOKUP_EXIT_CODES.layerMissing,
      { seat: 'stateSenate', benchmark: 'current' },
    ],
  ] as const)(
    'exits %s with its code, in text and JSON modes',
    async (kind, variant, exitCode, fields) => {
      const textHarness = harnessServing([respondJson(variant())]);
      expect(
        await runLookupCommand(textHarness.dependencies, argumentsFor(STATEHOUSE_FIXTURE.input)),
      ).toBe(exitCode);
      expect(textHarness.output.stdout()).toBe('');
      expect(textHarness.output.stderr().length).toBeGreaterThan(0);
      expect(outcomeRecords(textHarness)).toEqual([
        expect.objectContaining({ level: INFO_LEVEL, outcome: kind, ...fields }),
      ]);
      expectNoLeak(textHarness, STATEHOUSE_FORBIDDEN);

      const jsonHarness = harnessServing([respondJson(variant())]);
      expect(
        await runLookupCommand(
          jsonHarness.dependencies,
          argumentsFor(STATEHOUSE_FIXTURE.input, { json: true }),
        ),
      ).toBe(exitCode);
      expect(JSON.parse(jsonHarness.output.stdout())).toMatchObject({ outcome: kind, ...fields });
      expect(jsonHarness.output.stderr()).toBe('');
      expectNoLeak(jsonHarness, STATEHOUSE_FORBIDDEN);
    },
  );

  it('prints the miss JSON exactly as rendered', async () => {
    const harness = harnessServing([respondJson(withMatches(statehouse, westOhio))]);
    await runLookupCommand(
      harness.dependencies,
      argumentsFor(STATEHOUSE_FIXTURE.input, { json: true }),
    );
    expect(harness.output.stdout()).toBe(
      renderMissJson({ kind: 'ambiguous', matchCount: 2, benchmark: 'current' }),
    );
  });
});

describe('runLookupCommand on a thrown error', () => {
  it('exits 8 for a contract violation, with one error log line and one stderr line', async () => {
    const harness = harnessServing([respondJson(withCongressionalOrdinal(statehouse, 121, '120'))]);
    const exitCode = await runLookupCommand(
      harness.dependencies,
      argumentsFor(STATEHOUSE_FIXTURE.input),
    );
    expect(exitCode).toBe(LOOKUP_EXIT_CODES.censusContractViolation);
    const records = outcomeRecords(harness);
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({
      level: ERROR_LEVEL,
      outcome: 'failed',
      msg: LOOKUP_FAILED_MESSAGE,
      err: {
        code: 'GEO_CENSUS_CONTRACT_VIOLATION',
        context: { violation: 'congress-session-mismatch' },
      },
    });
    const stderrLines = harness.output.stderr().trimEnd().split('\n');
    expect(stderrLines).toHaveLength(1);
    expect(stderrLines[0]).toMatch(
      /^lookup failed \(GEO_CENSUS_CONTRACT_VIOLATION\): Census geocoder broke the district-layer contract/,
    );
    expect(harness.output.stdout()).toBe('');
    expectNoLeak(harness, STATEHOUSE_FORBIDDEN);
  });

  it('exits 8 when the geocoder envelope fails the schema', async () => {
    const harness = harnessServing([respondJson({ result: { addressMatches: 'nope' } })]);
    expect(
      await runLookupCommand(harness.dependencies, argumentsFor(STATEHOUSE_FIXTURE.input)),
    ).toBe(LOOKUP_EXIT_CODES.censusContractViolation);
    expect(outcomeRecords(harness)[0]).toMatchObject({ err: { code: 'HTTP_SCHEMA_MISMATCH' } });
    expectNoLeak(harness, STATEHOUSE_FORBIDDEN);
  });

  it('exits 1 when the Census stays down after the retry', async () => {
    const harness = harnessServing([
      respondText('Service Unavailable', 503, 'text/plain'),
      respondText('Service Unavailable', 503, 'text/plain'),
    ]);
    expect(
      await runLookupCommand(harness.dependencies, argumentsFor(STATEHOUSE_FIXTURE.input)),
    ).toBe(LOOKUP_EXIT_CODES.failure);
    expect(outcomeRecords(harness)[0]).toMatchObject({ err: { code: 'HTTP_RETRY_EXHAUSTED' } });
    expect(harness.output.stderr()).toMatch(
      /^lookup failed \(HTTP_RETRY_EXHAUSTED\): GET https:\/\/geocoding/,
    );
    const warnings = logRecordsWithMessage(harness.output, 'HTTP attempt failed; retrying');
    expect(warnings).toHaveLength(1);
    expectNoLeak(harness, STATEHOUSE_FORBIDDEN);
  });

  it('exits 1 for an HTML page where JSON was expected', async () => {
    const harness = harnessServing([
      respondText('<html><body>200 W Washington St blocked</body></html>', 200, 'text/html'),
    ]);
    expect(
      await runLookupCommand(harness.dependencies, argumentsFor(STATEHOUSE_FIXTURE.input)),
    ).toBe(LOOKUP_EXIT_CODES.failure);
    expectNoLeak(harness, STATEHOUSE_FORBIDDEN);
  });

  it('exits 130 when interrupted', async () => {
    const harness = harnessServing([hangUntilAborted()]);
    const interruption = new AbortController();
    interruption.abort();
    expect(
      await runLookupCommand(
        harness.dependencies,
        argumentsFor(STATEHOUSE_FIXTURE.input),
        interruption.signal,
      ),
    ).toBe(LOOKUP_EXIT_CODES.interrupted);
    expect(outcomeRecords(harness)[0]).toMatchObject({ err: { code: 'HTTP_ABORTED' } });
    expectNoLeak(harness, STATEHOUSE_FORBIDDEN);
  });

  it('exits 130 with nothing on stdout and no guidance when Ctrl-C comes after the Census answered no-match', async () => {
    const interruption = new AbortController();
    const harness = harnessServing([respondJson(currentNoMatch), respondJson(noMatchIn2020)]);
    const census = harness.dependencies.http;
    // The first Ctrl-C arrives once the last Census answer (the 2020 list) is in hand, so no
    // request is left to surface it as HTTP_ABORTED.
    const answerThenInterrupt: HttpClient = {
      ...census,
      getJson: (url, schema, options) =>
        census.getJson(url, schema, options).then((result) => {
          if (url.pathname.endsWith('/locations/onelineaddress')) {
            interruption.abort();
          }
          return result;
        }),
    };
    expect(
      await runLookupCommand(
        { ...harness.dependencies, http: answerThenInterrupt },
        argumentsFor(NO_MATCH_FIXTURE.input),
        interruption.signal,
      ),
    ).toBe(LOOKUP_EXIT_CODES.interrupted);
    expect(interruption.signal.aborted).toBe(true);
    expect(harness.output.stdout()).toBe('');
    expect(harness.output.stderr()).toBe(
      'lookup failed (GEO_LOOKUP_INTERRUPTED): Lookup interrupted after-legislator-lookup.\n',
    );
    expect(harness.output.stderr()).not.toContain(
      renderMissText({ kind: 'no-match', benchmarksTried: ['current', 'census2020'] }),
    );
    const records = outcomeRecords(harness);
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({
      level: ERROR_LEVEL,
      outcome: 'failed',
      msg: LOOKUP_FAILED_MESSAGE,
      err: {
        code: 'GEO_LOOKUP_INTERRUPTED',
        context: { phase: 'after-legislator-lookup' },
      },
    });
    expectNoLeak(harness, [NO_MATCH_FIXTURE.input, 'nonexistent', 'fixture way', 'address=']);
  });

  it('exits 1 when the database is unusable after a resolution', async () => {
    const harness = harnessServing([respondJson(statehouse)]);
    expect(
      await runLookupCommand(harness.dependencies, argumentsFor(STATEHOUSE_FIXTURE.input)),
    ).toBe(LOOKUP_EXIT_CODES.failure);
    expect(harness.output.stderr()).toMatch(/^lookup failed: The database was touched/);
    expectNoLeak(harness, STATEHOUSE_FORBIDDEN);
  });
});

describe('exit codes', () => {
  const sampleMisses: Readonly<Record<ResolutionMiss['kind'], ResolutionMiss>> = {
    'no-match': { kind: 'no-match', benchmarksTried: ['current', 'census2020'] },
    ambiguous: { kind: 'ambiguous', matchCount: 2, benchmark: 'current' },
    'outside-indiana': { kind: 'outside-indiana', stateFips: '39', benchmark: 'current' },
    'layer-missing': {
      kind: 'layer-missing',
      seat: 'stateHouse',
      presentLayerKeys: [],
      benchmark: 'current',
    },
    'placeholder-district': {
      kind: 'placeholder-district',
      seat: 'congressional',
      censusGeoid: '18ZZ',
      benchmark: 'census2020',
    },
  };

  it('maps every miss kind to its own code, 3 to 7', () => {
    const codes = RESOLUTION_MISS_KINDS.map((kind) => exitCodeForMiss(sampleMisses[kind]));
    expect(codes).toEqual([3, 4, 5, 7, 6]);
    expect(new Set(codes).size).toBe(RESOLUTION_MISS_KINDS.length);
  });

  it.each([
    [
      'CensusGeographyContractError',
      new CensusGeographyContractError({
        violation: 'unknown-district',
        seat: 'congressional',
        detail: {},
      }),
      8,
    ],
    [
      'HttpSchemaMismatchError',
      new HttpSchemaMismatchError({
        endpoint: 'GET https://geocoding.geo.census.gov/geocoder/geographies/onelineaddress',
        schemaError: z.string().safeParse(1).error ?? { issues: [] },
      }),
      8,
    ],
    [
      'DistrictReferenceError',
      new DistrictReferenceError({ problem: 'not-found', codes: ['IN-HD-97'], cycle: '2022' }),
      9,
    ],
    ['HttpAbortedError', new HttpAbortedError({ endpoint: 'GET https://example.test/' }), 130],
    ['LookupInterruptedError', new LookupInterruptedError('after-recent-activity'), 130],
    [
      'HttpRetryExhaustedError',
      new HttpRetryExhaustedError({
        endpoint: 'GET https://example.test/',
        reason: 'max-attempts',
        attempts: [],
      }),
      1,
    ],
    [
      'HttpStatusError',
      new HttpStatusError({
        endpoint: 'GET https://example.test/',
        status: 501,
        headers: {},
        bodyPreview: '',
      }),
      1,
    ],
    [
      'EnvValidationError',
      new EnvValidationError([{ variable: 'DATABASE_URL', problem: 'missing' }]),
      1,
    ],
    ['a plain Error', new Error('connect ECONNREFUSED 127.0.0.1:5433'), 1],
    ['a thrown string', 'boom', 1],
  ])('maps %s to %i', (_name, error, exitCode) => {
    expect(exitCodeForError(error)).toBe(exitCode);
  });

  it('uses distinct codes for every outcome', () => {
    const values = Object.values(LOOKUP_EXIT_CODES);
    expect(new Set(values).size).toBe(values.length);
  });
});

/** Besides the address: the Statehouse's 2020 point, in any form a leak could take. */
const FALLBACK_FORBIDDEN = [
  ...STATEHOUSE_FORBIDDEN,
  '161791915136',
  '767217599485',
  '-86.1617',
  '39.7672',
  '?x=',
  '&y=',
  'coordinates?',
];

/** The no-match guidance after both lists missed, as stderr shows it (design §3.8). */
const NO_MATCH_EVERYWHERE_FIRST_LINE =
  'The Census Geocoder found no match for that address in its current or 2020 Census address lists.';

describe('runLookupCommand after a Current miss (M1-14): the 2020 path', () => {
  /** A simulated Current gap for the Statehouse over the real recordings; the database is never usable. */
  function gapHarness(
    transformPointGeographies?: (body: RawPointGeographiesBody) => RawPointGeographiesBody,
  ): LookupCommandHarness {
    return createLookupCommandHarness({
      fetch: currentGapFetch({
        fetch: replayFetch({ directory: GEOCODER_FIXTURE_DIRECTORY }),
        gapInput: STATEHOUSE_FIXTURE.input,
        noMatchBody: currentNoMatch,
        transformPointGeographies,
      }),
      db: untouchableDatabase(),
      now: FIXED_NOW,
    });
  }

  it.each([
    [
      'outside-indiana',
      (body: RawPointGeographiesBody) => withStateFips(body, '39'),
      LOOKUP_EXIT_CODES.outsideIndiana,
      { stateFips: '39' },
    ],
    [
      'placeholder-district',
      (body: RawPointGeographiesBody) => withPlaceholderFeature(body, 'stateHouse'),
      LOOKUP_EXIT_CODES.placeholderDistrict,
      { seat: 'stateHouse', censusGeoid: '18ZZZ' },
    ],
    [
      'layer-missing',
      (body: RawPointGeographiesBody) => withoutLayer(body, 'stateSenate'),
      LOOKUP_EXIT_CODES.layerMissing,
      { seat: 'stateSenate' },
    ],
  ] as const)(
    'exits %s with its code, the fallback note, and benchmark census2020 in the one log line',
    async (kind, transform, exitCode, fields) => {
      const textHarness = gapHarness(transform);
      expect(
        await runLookupCommand(textHarness.dependencies, argumentsFor(STATEHOUSE_FIXTURE.input)),
      ).toBe(exitCode);
      expect(textHarness.output.stdout()).toBe('');
      expect(textHarness.output.stderr()).toContain(
        'Matched only in the 2020 Census address list; the current list has no match for it.\n',
      );
      expect(outcomeRecords(textHarness)).toEqual([
        expect.objectContaining({
          level: INFO_LEVEL,
          outcome: kind,
          ...fields,
          benchmark: 'census2020',
        }),
      ]);
      expectNoLeak(textHarness, FALLBACK_FORBIDDEN);

      const jsonHarness = gapHarness(transform);
      expect(
        await runLookupCommand(
          jsonHarness.dependencies,
          argumentsFor(STATEHOUSE_FIXTURE.input, { json: true }),
        ),
      ).toBe(exitCode);
      expect(JSON.parse(jsonHarness.output.stdout())).toMatchObject({
        outcome: kind,
        ...fields,
        benchmark: 'census2020',
      });
      expect(jsonHarness.output.stderr()).toBe('');
      expect(findForbiddenFragments(jsonHarness.output.stdout(), FALLBACK_FORBIDDEN)).toEqual([]);
      expectNoLeak(jsonHarness, FALLBACK_FORBIDDEN);
    },
  );

  it('exits 4 when the 2020 list matches several places, with the fallback note', async () => {
    const harness = harnessServing([
      respondJson(currentNoMatch),
      respondJson(withLocationMatchCount(statehouseIn2020, 3)),
    ]);
    expect(
      await runLookupCommand(harness.dependencies, argumentsFor(STATEHOUSE_FIXTURE.input)),
    ).toBe(LOOKUP_EXIT_CODES.ambiguousMatch);
    expect(harness.output.stderr()).toBe(
      renderMissText({ kind: 'ambiguous', matchCount: 3, benchmark: 'census2020' }),
    );
    expect(outcomeRecords(harness)).toEqual([
      expect.objectContaining({ outcome: 'ambiguous', matchCount: 3, benchmark: 'census2020' }),
    ]);
    expectNoLeak(harness, FALLBACK_FORBIDDEN);
  });

  it('exits 3 for the invented address with exactly the no-match guidance on stderr (AC 7)', async () => {
    const harness = createLookupCommandHarness({
      fetch: replayFetch({ directory: GEOCODER_FIXTURE_DIRECTORY }),
      db: untouchableDatabase(),
      now: FIXED_NOW,
    });
    expect(await runLookupCommand(harness.dependencies, argumentsFor(NO_MATCH_FIXTURE.input))).toBe(
      LOOKUP_EXIT_CODES.noMatch,
    );
    const stderr = harness.output.stderr();
    expect(stderr.split('\n')[0]).toBe(NO_MATCH_EVERYWHERE_FIRST_LINE);
    expect(stderr).toBe(
      renderMissText({ kind: 'no-match', benchmarksTried: ['current', 'census2020'] }),
    );
    expect(stderr.toLowerCase()).not.toContain('very new');
    expect(outcomeRecords(harness)).toEqual([
      expect.objectContaining({ outcome: 'no-match', benchmarksTried: ['current', 'census2020'] }),
    ]);
  });

  it('exits 1, never 3, when the 2020 request fails after its retry', async () => {
    const harness = harnessServing([
      respondJson(currentNoMatch),
      respondText('Service Unavailable', 503, 'text/plain'),
      respondText('Service Unavailable', 503, 'text/plain'),
    ]);
    expect(
      await runLookupCommand(harness.dependencies, argumentsFor(STATEHOUSE_FIXTURE.input)),
    ).toBe(LOOKUP_EXIT_CODES.failure);
    expect(outcomeRecords(harness)).toEqual([
      expect.objectContaining({
        level: ERROR_LEVEL,
        outcome: 'failed',
        err: expect.objectContaining({ code: 'HTTP_RETRY_EXHAUSTED' }),
      }),
    ]);
    expect(harness.output.stderr()).toMatch(
      /^lookup failed \(HTTP_RETRY_EXHAUSTED\): GET https:\/\/geocoding\.geo\.census\.gov\/geocoder\/locations\/onelineaddress /,
    );
    expectNoLeak(harness, FALLBACK_FORBIDDEN);
  });

  it('exits 8 when the coordinates envelope fails the schema, without the point', async () => {
    const harness = harnessServing([
      respondJson(currentNoMatch),
      respondJson(statehouseIn2020),
      respondJson({ result: {} }),
    ]);
    expect(
      await runLookupCommand(harness.dependencies, argumentsFor(STATEHOUSE_FIXTURE.input)),
    ).toBe(LOOKUP_EXIT_CODES.censusContractViolation);
    expect(outcomeRecords(harness)[0]).toMatchObject({ err: { code: 'HTTP_SCHEMA_MISMATCH' } });
    expectNoLeak(harness, FALLBACK_FORBIDDEN);
  });

  it('exits 1 when the database is unusable after a 2020 resolution: it resolves before touching it', async () => {
    const harness = gapHarness();
    expect(
      await runLookupCommand(harness.dependencies, argumentsFor(STATEHOUSE_FIXTURE.input)),
    ).toBe(LOOKUP_EXIT_CODES.failure);
    expect(harness.output.stderr()).toMatch(/^lookup failed: The database was touched/);
    expectNoLeak(harness, FALLBACK_FORBIDDEN);
  });
});

describe('the stderr leak scan exempts the whole no-match guidance, never its example strings alone', () => {
  /** The command's dependencies, with an echo of the Statehouse input after each stderr write. */
  function echoingInputOnStderr(harness: LookupCommandHarness): LookupCommandDependencies {
    return {
      ...harness.dependencies,
      writeStderr: (text: string): void =>
        harness.dependencies.writeStderr(`${text}Searched for: ${STATEHOUSE_FIXTURE.input}\n`),
    };
  }

  it.each([
    [
      'a no-match, whose guidance quotes the same address',
      () => [respondJson(currentNoMatch), respondJson(noMatchIn2020)],
      LOOKUP_EXIT_CODES.noMatch,
    ],
    [
      'an ambiguous match',
      () => [respondJson(withMatches(statehouse, westOhio))],
      LOOKUP_EXIT_CODES.ambiguousMatch,
    ],
  ] as const)(
    '%s: the scan finds an echo of the Statehouse input injected into stderr',
    async (_miss, steps, exitCode) => {
      const harness = harnessServing(steps());
      expect(
        await runLookupCommand(
          echoingInputOnStderr(harness),
          argumentsFor(STATEHOUSE_FIXTURE.input),
        ),
      ).toBe(exitCode);
      expect(findRunLeaks(harness, STATEHOUSE_FORBIDDEN)).toEqual({
        log: [],
        stderr: [STATEHOUSE_FIXTURE.input, 'washington', '46204'],
        logKeys: [],
        safetyNet: [],
      });
      // Removing the example strings wherever they stood, as the scan used to, erased the echo too.
      expect(
        findForbiddenFragments(
          withoutGuidanceExamples(harness.output.stderr()),
          STATEHOUSE_FORBIDDEN,
        ),
      ).toEqual([]);
    },
  );
});
