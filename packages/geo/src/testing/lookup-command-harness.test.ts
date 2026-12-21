/**
 * The lookup command harness itself (M1-14 review). Its log sink must stamp every line with the
 * harness's frozen clock: pino stamps `time` from the wall clock, and a wall clock at …:39.76x put
 * the Statehouse latitude's leading digits into the log the leak scans read (finding 1). Its stderr
 * exemption must be the whole no-match guidance, never the guidance's example strings alone, since
 * the Statehouse test input is one of them (finding 2).
 */
import {
  createLogger,
  isLocationKey,
  REDACTED_ADDRESS_PLACEHOLDER,
  replayFetch,
  unwrapOrThrow,
} from '@just-us/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseAddressInput } from '../address-input.js';
import type { LookupArguments } from '../command/lookup-arguments.js';
import { LOOKUP_EXIT_CODES } from '../command/lookup-exit-codes.js';
import { NO_MATCH_GUIDANCE_EXAMPLES, renderMissText } from '../command/render-lookup-report.js';
import { runLookupCommand } from '../command/run-lookup-command.js';
import { NO_MATCH_FIXTURE, STATEHOUSE_FIXTURE } from './geocoder-fixture-addresses.js';
import { GEOCODER_FIXTURE_DIRECTORY } from './geocoder-fixtures.js';
import {
  createLookupCommandHarness,
  findLocationLogKeys,
  findSafetyNetChanges,
  withoutNoMatchGuidance,
} from './lookup-command-harness.js';
import { untouchableDatabase } from './untouchable-database.js';

/** The harness clock, frozen where the command tests freeze it. */
const FROZEN_NOW = Date.parse('2026-09-27T15:00:00Z');
const FROZEN_ISO_TIME = new Date(FROZEN_NOW).toISOString();
/** A wall-clock instant whose ISO form contains COORDINATE_FRAGMENT. */
const COORDINATE_SHAPED_WALL_CLOCK = new Date('2026-10-03T07:09:39.765Z');
/** The Statehouse latitude's leading digits, which every run-lookup-command leak scan forbids. */
const COORDINATE_FRAGMENT = '39.76';

function argumentsFor(input: string): LookupArguments {
  return {
    address: unwrapOrThrow(parseAddressInput(input), (problem) => new Error(problem.reason)),
    json: false,
    limit: 5,
  };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('the harness log sink', () => {
  it('stamps every line with the frozen clock, so a coordinate-shaped wall-clock time cannot reach the leak scans', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: COORDINATE_SHAPED_WALL_CLOCK });
    // The hazard is live: a logger without the harness's sink stamps this wall clock.
    const unpinnedLines: string[] = [];
    createLogger({
      destination: { write: (line: string): void => void unpinnedLines.push(line) },
    }).info('probe');
    expect(unpinnedLines.join('')).toContain(
      `"time":"${COORDINATE_SHAPED_WALL_CLOCK.toISOString()}"`,
    );

    const harness = createLookupCommandHarness({
      fetch: replayFetch({ directory: GEOCODER_FIXTURE_DIRECTORY }),
      db: untouchableDatabase(),
      now: FROZEN_NOW,
    });
    expect(await runLookupCommand(harness.dependencies, argumentsFor(NO_MATCH_FIXTURE.input))).toBe(
      LOOKUP_EXIT_CODES.noMatch,
    );

    const records = harness.output.logRecords();
    // The HTTP client's lines for both requests, then the command's own line.
    expect(records.length).toBeGreaterThan(2);
    expect(records.map(({ time }) => time)).toEqual(records.map(() => FROZEN_ISO_TIME));
    expect(harness.output.rawLog()).not.toContain(COORDINATE_FRAGMENT);
  });
});

describe('withoutNoMatchGuidance', () => {
  const printedGuidance = renderMissText({
    kind: 'no-match',
    benchmarksTried: ['current', 'census2020'],
  });
  const echo = `Searched for: ${STATEHOUSE_FIXTURE.input}\n`;

  it('removes the guidance the CLI prints after a miss on both address lists', () => {
    expect(withoutNoMatchGuidance(printedGuidance)).toBe('');
  });

  it('keeps an echo of the Statehouse input beside the guidance, which quotes the same address', () => {
    expect(withoutNoMatchGuidance(`${printedGuidance}${echo}`)).toBe(echo);
    expect(withoutNoMatchGuidance(`${echo}${printedGuidance}`)).toBe(echo);
  });

  it('never removes an example string on its own', () => {
    for (const example of NO_MATCH_GUIDANCE_EXAMPLES) {
      const failureLine = `lookup failed: ${example}\n`;
      expect(withoutNoMatchGuidance(failureLine)).toBe(failureLine);
    }
  });

  it('keeps a guidance paragraph that something was inserted into, examples and all', () => {
    const altered = printedGuidance.replace('PO boxes', `${echo}PO boxes`);
    expect(altered).not.toBe(printedGuidance);
    expect(withoutNoMatchGuidance(altered)).toBe(altered);
  });
});

/** A public building, never a resident's address. */
const STATEHOUSE_STREET = '200 W Washington St';

function logLine(record: Readonly<Record<string, unknown>>): string {
  return `${JSON.stringify({ level: 30, time: FROZEN_ISO_TIME, ...record })}\n`;
}

describe('findSafetyNetChanges', () => {
  it('reports a location key with its path, at any depth', () => {
    expect(findSafetyNetChanges([logLine({ msg: 'ok', zip5: '46204' })])).toEqual([
      { lineIndex: 0, kind: 'location-key', keyPath: 'zip5' },
    ]);
    expect(findSafetyNetChanges([logLine({ err: { context: [{ userLat: 1 }] } })])).toEqual([
      { lineIndex: 0, kind: 'location-key', keyPath: 'err.context[0].userLat' },
    ]);
  });

  it('reports an address-shaped key', () => {
    expect(findSafetyNetChanges([logLine({ msg: 'ok', [STATEHOUSE_STREET]: 1 })])).toEqual([
      { lineIndex: 0, kind: 'address-shaped-key', keyPath: STATEHOUSE_STREET },
    ]);
  });

  it('reports a value the net would scrub, without the value', () => {
    const changes = findSafetyNetChanges([
      logLine({ msg: 'clean' }),
      logLine({ msg: `lookup for ${STATEHOUSE_STREET}` }),
    ]);
    expect(changes).toEqual([{ lineIndex: 1, kind: 'value-scrubbed' }]);
    expect(JSON.stringify(changes)).not.toContain('Washington');
  });

  it('passes a clean line and a line already carrying the placeholder', () => {
    expect(
      findSafetyNetChanges([
        logLine({ msg: 'address lookup finished', legislatorCount: 5, violation: 'none' }),
        logLine({ msg: `GET ${REDACTED_ADDRESS_PLACEHOLDER} failed` }),
      ]),
    ).toEqual([]);
  });

  it('compares parsed values, so integer-like key order and duplicate keys are not changes', () => {
    expect(findSafetyNetChanges(['{"level":30,"b":1,"2":2,"msg":"x","msg":"y"}\n'])).toEqual([]);
  });

  it('passes every line of a real no-match run (the controls, not the net, keep the log clean)', async () => {
    const harness = createLookupCommandHarness({
      fetch: replayFetch({ directory: GEOCODER_FIXTURE_DIRECTORY }),
      db: untouchableDatabase(),
      now: FROZEN_NOW,
    });
    await runLookupCommand(harness.dependencies, argumentsFor(NO_MATCH_FIXTURE.input));
    expect(harness.output.logLines().length).toBeGreaterThan(2);
    expect(findSafetyNetChanges(harness.output.logLines())).toEqual([]);
  });
});

describe('findLocationLogKeys', () => {
  const DROPPED = [
    'address',
    'matchedAddress',
    'zip',
    'zipCode',
    'zip5',
    'zipPlus4',
    'residentZip',
    'postal',
    'userLat',
    'homeLng',
    'matchedCoords',
    'ipAddr',
  ] as const;
  const KEPT = [
    'legislatorCount',
    'violation',
    'latency',
    'zipper',
    'plat',
    'unzip',
    'gzip',
    'related',
    'isLong',
    'coordinator',
  ] as const;

  it('agrees with isLocationKey from @just-us/shared on every key', () => {
    for (const key of [...DROPPED, ...KEPT]) {
      expect(findLocationLogKeys({ [key]: 1 })).toEqual(isLocationKey(key) ? [key] : []);
    }
    expect(DROPPED.every((key) => isLocationKey(key))).toBe(true);
    expect(KEPT.some((key) => isLocationKey(key))).toBe(false);
  });

  it('finds keys at any depth, inside arrays too', () => {
    expect(findLocationLogKeys([{ outer: { postal: 1, list: [{ userLat: 2 }] } }])).toEqual([
      'postal',
      'userLat',
    ]);
  });
});
