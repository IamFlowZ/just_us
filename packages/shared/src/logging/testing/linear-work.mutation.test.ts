import { describe, expect, it } from 'vitest';
import { LinearBoundExceededError } from '../../testing/calibrated-linear-time.js';
import {
  REDACTED_ADDRESS_PLACEHOLDER,
  redactSerializedLogLine,
  scrubStreetAddresses,
} from '../redaction.js';
import { type NormalisedView, normalisedViews } from '../text-normalisation.js';
import type { WorkMeter } from '../work-meter.js';
import {
  assertLinearLineRedaction,
  assertLinearNormalisation,
  assertLinearScrub,
} from './linear-work.js';

/**
 * Mutation tests for the linear-work assertions that replaced the wall-clock budgets (M2-20). Each
 * planted regression below is quadratic, and is passed through the same seam (the implementation
 * parameter of `assertLinearNormalisation`, `assertLinearScrub`, `assertLinearLineRedaction`) that
 * `text-normalisation.test.ts`, `redaction.test.ts`, `redaction.round2.acceptance.test.ts` and
 * `create-logger.test.ts` use with the real implementation. Every plant must fail its assertion and
 * every real implementation must pass the same one, on the same input. Two kinds of plant:
 * - extra work in our own code, which the real, metered implementation reports (each plant calls it
 *   repeatedly), caught by the counts;
 * - extra work inside V8's regular-expression engine, invisible to the counts (each plant's counts
 *   are the real implementation's), caught by the calibrated timing.
 * Inputs are 16 KiB (8 KiB for the timed plants, which are timed up to six times), not the quarter
 * mebibyte of the real tests, so a plant fails in about a second instead of minutes; the bounds are
 * relative to input length, so they bite at any size. At 8 KiB a timed plant costs about 2,000
 * calibration passes against an allowance of 400.
 */

const MUTATION_INPUT_LENGTH = 16 * 1_024;
const TIMED_MUTATION_INPUT_LENGTH = 8 * 1_024;
/** The planted prefix rescans run once per this many code units: quadratic, with a small constant. */
const PREFIX_RESCAN_STEP = 128;

const filler =
  'Processed HB 1001 - roll call 119-2-00244 recorded 57-41; GEOID 18097; ' +
  'ingest federal:bills:119 at 2026-09-26T00:00:00Z. 200 W Washington St, Indianapolis. ';
const percentEncodedLine = encodeURIComponent(
  filler.repeat(Math.ceil(MUTATION_INPUT_LENGTH / filler.length)),
).slice(0, MUTATION_INPUT_LENGTH);
const backslashRun = '\\'.repeat(TIMED_MUTATION_INPUT_LENGTH);
/** Many house-number starts and no street type: a backtracking address pattern rescans the rest. */
const numberedWords = '1 a '.repeat(TIMED_MUTATION_INPUT_LENGTH / '1 a '.length);

/** The ends of the prefixes a planted rescan visits: every {@link PREFIX_RESCAN_STEP} code units. */
function prefixEnds(text: string): readonly number[] {
  return Array.from(
    { length: Math.floor(text.length / PREFIX_RESCAN_STEP) },
    (_, index) => (index + 1) * PREFIX_RESCAN_STEP,
  );
}

/**
 * Planted: re-normalises everything before each step, as a normaliser that restarted from the
 * beginning of the line at each sequence would.
 */
function prefixRescanningNormaliser(text: string, meter: WorkMeter): readonly NormalisedView[] {
  for (const end of prefixEnds(text)) {
    normalisedViews(text.slice(0, end), meter);
  }
  return normalisedViews(text, meter);
}

/**
 * Planted: the JSON-escape pattern without its `(?<!\\)` guard, which rescans the rest of a run of
 * backslashes from every position inside it (the regression the guard's comment warns of).
 */
const UNGUARDED_ESCAPE_PATTERN = /\\+[nrt]/g;
function backtrackingNormaliser(text: string, meter: WorkMeter): readonly NormalisedView[] {
  text.replace(UNGUARDED_ESCAPE_PATTERN, (sequence) => sequence);
  return normalisedViews(text, meter);
}

/** Planted: re-scrubs everything before each step. */
function prefixRescanningScrubber(text: string, meter: WorkMeter): string {
  for (const end of prefixEnds(text)) {
    scrubStreetAddresses(text.slice(0, end), meter);
  }
  return scrubStreetAddresses(text, meter);
}

/**
 * Planted: an address pattern whose street-name words can be re-split by backtracking, so each
 * house number rescans the rest of the line when no street type follows.
 */
const BACKTRACKING_ADDRESS_PATTERN = /\d+(?:\s+\w+)*\s+St\b/g;
function backtrackingScrubber(text: string, meter: WorkMeter): string {
  text.replace(BACKTRACKING_ADDRESS_PATTERN, (match) => match);
  return scrubStreetAddresses(text, meter);
}

/** The first suffix of a duplicate key, as in the real redactor. */
const FIRST_DUPLICATE_KEY_NUMBER = 2;

/**
 * Planted, a test-only copy of the log hook with the bug M1-03 fixed: a key that scrubs to the same
 * text as an earlier one is numbered by trying `(2)`, `(3)`, … from the start every time, so the
 * n-th duplicate tries n spellings. It reports to the meter where the real redactor does.
 */
function restartingLineRedactor(line: string, meter: WorkMeter): string {
  const parsed: unknown = JSON.parse(line);
  if (typeof parsed !== 'object' || parsed === null) {
    throw new TypeError('the planted redactor only takes a serialised object');
  }
  const taken = new Set<string>();
  const numberedEntries = Object.entries(parsed).map(([key, value]): readonly [string, unknown] => {
    meter.count('record-value', 1);
    const scrubbedKey = scrubStreetAddresses(key, meter);
    if (!taken.has(scrubbedKey)) {
      taken.add(scrubbedKey);
      return [scrubbedKey, value];
    }
    for (let duplicateNumber = FIRST_DUPLICATE_KEY_NUMBER; ; duplicateNumber += 1) {
      meter.count('duplicate-key-probe', 1);
      const spelling = `${scrubbedKey} (${duplicateNumber})`;
      if (!taken.has(spelling)) {
        taken.add(spelling);
        return [spelling, value];
      }
    }
  });
  return `${JSON.stringify(Object.fromEntries(numberedEntries))}\n`;
}

/**
 * Enough same-text keys that restarting tries about half a million spellings, thirty times the
 * bound for a line of this length, in a fraction of a second.
 */
const SAME_TEXT_KEY_COUNT = 1_000;
const addressKeyedLine = JSON.stringify(
  Object.fromEntries(
    Array.from({ length: SAME_TEXT_KEY_COUNT }, (_, index) => [`${index + 1} Main St`, index]),
  ),
);

describe('linear-work assertions catch a quadratic normaliser', () => {
  it('pass the real normaliser on a percent-encoded line', () => {
    expect(() => assertLinearNormalisation(normalisedViews, percentEncodedLine)).not.toThrow();
  });

  it('fail a normaliser that rescans the line before each step (counted)', () => {
    expect(() => assertLinearNormalisation(prefixRescanningNormaliser, percentEncodedLine)).toThrow(
      LinearBoundExceededError,
    );
  });

  it('pass the real normaliser on a run of backslashes', () => {
    expect(() => assertLinearNormalisation(normalisedViews, backslashRun)).not.toThrow();
  });

  it('fail a normaliser whose escape pattern backtracks through a run of backslashes (timed)', () => {
    expect(() => assertLinearNormalisation(backtrackingNormaliser, backslashRun)).toThrow(
      /took .* over the allowance/,
    );
  });
});

describe('linear-work assertions catch a quadratic scrubber', () => {
  it('pass the real scrubber on a percent-encoded line', () => {
    expect(() => assertLinearScrub(scrubStreetAddresses, percentEncodedLine)).not.toThrow();
  });

  it('fail a scrubber that rescans the line before each step (counted)', () => {
    expect(() => assertLinearScrub(prefixRescanningScrubber, percentEncodedLine)).toThrow(
      /pattern-pass/,
    );
  });

  it('pass the real scrubber on numbered words with no street type', () => {
    expect(() => assertLinearScrub(scrubStreetAddresses, numberedWords)).not.toThrow();
  });

  it('fail a scrubber whose address pattern backtracks at every house number (timed)', () => {
    expect(() => assertLinearScrub(backtrackingScrubber, numberedWords)).toThrow(
      /took .* over the allowance/,
    );
  });
});

describe('linear-work assertions catch quadratic duplicate-key numbering', () => {
  it('pass the real log hook on same-text keys', () => {
    const work = assertLinearLineRedaction(redactSerializedLogLine, addressKeyedLine);
    expect(work['duplicate-key-probe']).toBe(SAME_TEXT_KEY_COUNT - 1);
  });

  it('fail a log hook that restarts numbering at (2) for every duplicate (counted)', () => {
    expect(() => assertLinearLineRedaction(restartingLineRedactor, addressKeyedLine)).toThrow(
      /duplicate-key-probe/,
    );
  });

  it('plants a redactor that still redacts, so only its cost is wrong', () => {
    const redacted = restartingLineRedactor(addressKeyedLine, { count: () => undefined });
    expect(redacted).not.toContain('Main St');
    expect(redacted).toContain(`${REDACTED_ADDRESS_PLACEHOLDER} (${SAME_TEXT_KEY_COUNT})`);
  });
});
