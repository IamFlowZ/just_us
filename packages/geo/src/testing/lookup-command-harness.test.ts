/**
 * The lookup command harness itself. Its log sink must stamp every line with the harness's frozen
 * clock: pino stamps `time` from the wall clock, and a wall clock at …:39.76x put the Statehouse
 * latitude's leading digits into the log the leak scans read (M1-14 review, finding 1).
 */
import { createLogger, replayFetch, unwrapOrThrow } from '@just-us/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseAddressInput } from '../address-input.js';
import type { LookupArguments } from '../command/lookup-arguments.js';
import { LOOKUP_EXIT_CODES } from '../command/lookup-exit-codes.js';
import { runLookupCommand } from '../command/run-lookup-command.js';
import { NO_MATCH_FIXTURE } from './geocoder-fixture-addresses.js';
import { GEOCODER_FIXTURE_DIRECTORY } from './geocoder-fixtures.js';
import { createLookupCommandHarness } from './lookup-command-harness.js';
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
  it('stamps every line with the frozen clock, so a wall clock at …:39.765 cannot reach the leak scans', async () => {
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
