/**
 * Acceptance tests for `runLookupCommand`, derived from the card's acceptance criteria (CLI exit
 * codes) and the implementer's attack list item "leaks on failure paths (LOG_LEVEL=trace, network
 * errors, schema mismatch, ambiguous results -- capture everything written to stdout/stderr and
 * every error's message/context and assert no fixture address, ZIP, or coordinate appears)". Every
 * case here uses `untouchableDatabase()`, which independently proves the design's claim that "a miss
 * is returned before any database access" for every exit code that does not require district
 * reference data (2 and 9 are covered elsewhere: 2 in lookup-arguments.acceptance.test.ts, since it
 * is produced by parseLookupArguments, not runLookupCommand; 9, and the success path 0, need a real
 * seeded database and are covered in run-lookup-command.acceptance.integration.test.ts).
 */
import { unwrapOrThrow } from '@just-us/shared';
import { describe, expect, it } from 'vitest';
import { parseAddressInput } from '../address-input.js';
import {
  failWithNetworkError,
  hangUntilAborted,
  respondJson,
  respondText,
} from '../testing/fake-fetch.js';
import {
  STATEHOUSE_FIXTURE,
  WEST_OHIO_STREET_FIXTURE,
} from '../testing/geocoder-fixture-addresses.js';
import {
  loadRecordedGeocoderBody,
  withMatches,
  withoutLayer,
  withPlaceholderFeature,
} from '../testing/geocoder-fixtures.js';
import {
  commandLogRecords,
  createLookupCommandHarness,
  findForbiddenFragments,
  findLocationLogKeys,
  findSafetyNetChanges,
  type LookupCommandHarness,
  withoutNoMatchGuidance,
} from '../testing/lookup-command-harness.js';
import { untouchableDatabase } from '../testing/untouchable-database.js';
import type { LookupArguments } from './lookup-arguments.js';
import { LOOKUP_EXIT_CODES } from './lookup-exit-codes.js';
import { renderMissText } from './render-lookup-report.js';
import {
  LOOKUP_FAILED_MESSAGE,
  LOOKUP_FINISHED_MESSAGE,
  runLookupCommand,
} from './run-lookup-command.js';

const FIXED_NOW = Date.parse('2026-09-27T15:00:00Z');
/** Present in the Statehouse fixture's raw recorded body: coordinates, ZIP, street words. */
const STATEHOUSE_FORBIDDEN_FRAGMENTS = [
  STATEHOUSE_FIXTURE.input,
  STATEHOUSE_FIXTURE.expected.matchedAddress,
  'washington',
  '46204',
  '-86.16',
  '39.76',
  'address=',
  'onelineaddress?',
];

/** The raw feature's GEOID (a geographies feature is an opaque Record<string, unknown> at this boundary). */
function readGeoid(feature: Readonly<Record<string, unknown>>): unknown {
  // biome-ignore lint/complexity/useLiteralKeys: feature is Record<string, unknown>; noPropertyAccessFromIndexSignature requires brackets
  return feature['GEOID'];
}

/** '1807' -> '3907': keeps the district part, replaces the Indiana state FIPS prefix with Ohio's. */
function rekeyToOhio(geoid: unknown): unknown {
  return typeof geoid === 'string' ? `39${geoid.slice(2)}` : geoid;
}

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

function harnessOver(
  fetch: Parameters<typeof createLookupCommandHarness>[0]['fetch'],
): LookupCommandHarness {
  return createLookupCommandHarness({ fetch, db: untouchableDatabase(), now: FIXED_NOW });
}

function expectNoLeak(
  harness: LookupCommandHarness,
  forbidden: ReadonlyArray<string> = STATEHOUSE_FORBIDDEN_FRAGMENTS,
): void {
  expect(findForbiddenFragments(harness.output.stdout(), forbidden)).toEqual([]);
  expect(
    findForbiddenFragments(withoutNoMatchGuidance(harness.output.stderr()), forbidden),
  ).toEqual([]);
  expect(findForbiddenFragments(harness.output.rawLog(), forbidden)).toEqual([]);
  expect(findLocationLogKeys(harness.output.logRecords())).toEqual([]);
  expect(findSafetyNetChanges(harness.output.logLines())).toEqual([]);
}

describe('runLookupCommand (exit codes 1, 3-8, 130; a miss never touches the database)', () => {
  it('a no-match response exits 3, with exactly one finished log line and no database access', async () => {
    const body = await loadRecordedGeocoderBody(STATEHOUSE_FIXTURE.input);
    const withNoMatch = { ...body, result: { ...body.result, addressMatches: [] } };
    const harness = harnessOver(() =>
      Promise.resolve(
        new Response(JSON.stringify(withNoMatch), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      ),
    );
    const code = await runLookupCommand(
      harness.dependencies,
      argumentsFor(STATEHOUSE_FIXTURE.input),
    );
    expect(code).toBe(LOOKUP_EXIT_CODES.noMatch);
    expect(
      // biome-ignore lint/complexity/useLiteralKeys: r is Readonly<Record<string, unknown>>; noPropertyAccessFromIndexSignature requires brackets
      commandLogRecords(harness.output).filter((r) => r['msg'] === LOOKUP_FINISHED_MESSAGE),
    ).toHaveLength(1);
    // stderr is exactly the fixed guidance: the one text the leak scan removes, and only whole.
    expect(harness.output.stderr()).toBe(
      renderMissText({ kind: 'no-match', benchmarksTried: ['current', 'census2020'] }),
    );
    expectNoLeak(harness);
  });

  it('an ambiguous response (two real recorded matches) exits 4 and leaks neither candidate', async () => {
    const [statehouse, ohio] = await Promise.all([
      loadRecordedGeocoderBody(STATEHOUSE_FIXTURE.input),
      loadRecordedGeocoderBody(WEST_OHIO_STREET_FIXTURE.input),
    ]);
    const body = withMatches(statehouse, ohio);
    const harness = harnessOver(respondJson(body));
    const code = await runLookupCommand(
      harness.dependencies,
      argumentsFor(STATEHOUSE_FIXTURE.input),
    );
    expect(code).toBe(LOOKUP_EXIT_CODES.ambiguousMatch);
    expectNoLeak(harness, [
      ...STATEHOUSE_FORBIDDEN_FRAGMENTS,
      WEST_OHIO_STREET_FIXTURE.input,
      WEST_OHIO_STREET_FIXTURE.expected.matchedAddress,
      'ohio',
    ]);
  });

  it('an outside-Indiana response exits 5', async () => {
    const body = await loadRecordedGeocoderBody(STATEHOUSE_FIXTURE.input);
    const foreign = {
      ...body,
      result: {
        ...body.result,
        addressMatches: body.result.addressMatches.map((match) => ({
          ...match,
          geographies: Object.fromEntries(
            Object.entries(match.geographies).map(([key, features]) => [
              key,
              features.map((feature) => ({
                ...feature,
                STATE: '39',
                GEOID: rekeyToOhio(readGeoid(feature)),
              })),
            ]),
          ),
        })),
      },
    };
    const harness = harnessOver(respondJson(foreign));
    const code = await runLookupCommand(
      harness.dependencies,
      argumentsFor(STATEHOUSE_FIXTURE.input),
    );
    expect(code).toBe(LOOKUP_EXIT_CODES.outsideIndiana);
    expectNoLeak(harness);
  });

  it('a placeholder-district response exits 6', async () => {
    const body = withPlaceholderFeature(
      await loadRecordedGeocoderBody(STATEHOUSE_FIXTURE.input),
      'stateHouse',
    );
    const harness = harnessOver(respondJson(body));
    const code = await runLookupCommand(
      harness.dependencies,
      argumentsFor(STATEHOUSE_FIXTURE.input),
    );
    expect(code).toBe(LOOKUP_EXIT_CODES.placeholderDistrict);
    expectNoLeak(harness);
  });

  it('a layer-missing response exits 7', async () => {
    const body = withoutLayer(
      await loadRecordedGeocoderBody(STATEHOUSE_FIXTURE.input),
      'stateSenate',
    );
    const harness = harnessOver(respondJson(body));
    const code = await runLookupCommand(
      harness.dependencies,
      argumentsFor(STATEHOUSE_FIXTURE.input),
    );
    expect(code).toBe(LOOKUP_EXIT_CODES.layerMissing);
    expectNoLeak(harness);
  });

  it('a Census contract violation (missing CDSESSN) exits 8, logged once at error, still no leak', async () => {
    const body = await loadRecordedGeocoderBody(STATEHOUSE_FIXTURE.input);
    const [firstMatch] = body.result.addressMatches;
    const broken = {
      ...body,
      result: {
        ...body.result,
        addressMatches: [
          {
            ...firstMatch,
            geographies: Object.fromEntries(
              Object.entries(firstMatch?.geographies ?? {}).map(([key, features]) => [
                key,
                key.includes('Congressional')
                  ? features.map(({ CDSESSN: _drop, ...rest }) => rest)
                  : features,
              ]),
            ),
          },
        ],
      },
    };
    const harness = harnessOver(respondJson(broken));
    const code = await runLookupCommand(
      harness.dependencies,
      argumentsFor(STATEHOUSE_FIXTURE.input),
    );
    expect(code).toBe(LOOKUP_EXIT_CODES.censusContractViolation);
    const failedLines = harness.output
      .logRecords()
      // biome-ignore lint/complexity/useLiteralKeys: r is Readonly<Record<string, unknown>>; noPropertyAccessFromIndexSignature requires brackets
      .filter((r) => r['msg'] === LOOKUP_FAILED_MESSAGE);
    expect(failedLines).toHaveLength(1);
    expect((failedLines[0] as { err?: { code?: string } }).err?.code).toBe(
      'GEO_CENSUS_CONTRACT_VIOLATION',
    );
    expectNoLeak(harness);
  });

  it('a schema-mismatch response (well-formed JSON, wrong shape) also exits 8, via HTTP_SCHEMA_MISMATCH', async () => {
    const harness = harnessOver(respondJson({ result: { addressMatches: 'not-an-array' } }));
    const code = await runLookupCommand(
      harness.dependencies,
      argumentsFor(STATEHOUSE_FIXTURE.input),
    );
    expect(code).toBe(LOOKUP_EXIT_CODES.censusContractViolation);
    expectNoLeak(harness);
  });

  it('a network error on every attempt exits 1, and the failure line never contains the address or query', async () => {
    const harness = harnessOver(failWithNetworkError());
    const code = await runLookupCommand(
      harness.dependencies,
      argumentsFor(STATEHOUSE_FIXTURE.input),
    );
    expect(code).toBe(LOOKUP_EXIT_CODES.failure);
    expectNoLeak(harness);
    expect(harness.output.stderr().length).toBeGreaterThan(0);
  });

  it('a 5xx exhausted on every attempt exits 1', async () => {
    const harness = harnessOver(respondText('Service Unavailable', 503, 'text/plain'));
    const code = await runLookupCommand(
      harness.dependencies,
      argumentsFor(STATEHOUSE_FIXTURE.input),
    );
    expect(code).toBe(LOOKUP_EXIT_CODES.failure);
    expectNoLeak(harness);
  });

  it('an HTML 200 (outage/bot-defence page) exits 1 via HTTP_UNEXPECTED_MISS', async () => {
    const harness = harnessOver(respondText('<html>blocked</html>', 200, 'text/html'));
    const code = await runLookupCommand(
      harness.dependencies,
      argumentsFor(STATEHOUSE_FIXTURE.input),
    );
    expect(code).toBe(LOOKUP_EXIT_CODES.failure);
    expectNoLeak(harness);
  });

  it('a caller abort exits 130 (128 + SIGINT), never a generic failure', async () => {
    const harness = harnessOver(hangUntilAborted());
    const controller = new AbortController();
    const promise = runLookupCommand(
      harness.dependencies,
      argumentsFor(STATEHOUSE_FIXTURE.input),
      controller.signal,
    );
    controller.abort(new Error('SIGINT'));
    const code = await promise;
    expect(code).toBe(LOOKUP_EXIT_CODES.interrupted);
    expect(LOOKUP_EXIT_CODES.interrupted).toBe(130);
    expectNoLeak(harness);
  });
});

describe('runLookupCommand (--json shape for a miss)', () => {
  it('prints {"outcome": "ambiguous", "matchCount": n} to stdout under --json, nothing to stderr', async () => {
    const [statehouse, ohio] = await Promise.all([
      loadRecordedGeocoderBody(STATEHOUSE_FIXTURE.input),
      loadRecordedGeocoderBody(WEST_OHIO_STREET_FIXTURE.input),
    ]);
    const harness = harnessOver(respondJson(withMatches(statehouse, ohio)));
    const code = await runLookupCommand(
      harness.dependencies,
      argumentsFor(STATEHOUSE_FIXTURE.input, { json: true }),
    );
    expect(code).toBe(LOOKUP_EXIT_CODES.ambiguousMatch);
    expect(JSON.parse(harness.output.stdout())).toEqual({
      outcome: 'ambiguous',
      matchCount: 2,
      benchmark: 'current',
    });
    expect(harness.output.stderr()).toBe('');
  });
});
