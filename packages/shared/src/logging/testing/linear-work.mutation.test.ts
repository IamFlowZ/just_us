import { describe, expect, it } from 'vitest';
import { LinearBoundExceededError } from '../../testing/calibrated-linear-time.js';
import {
  REDACTED_ADDRESS_PLACEHOLDER,
  redactSerializedLogLine,
  scrubStreetAddresses,
} from '../redaction.js';
import { type NormalisedView, normalisedViews } from '../text-normalisation.js';
import { NO_WORK_METER, type WorkMeter } from '../work-meter.js';
import {
  assertLinearLineRedaction,
  assertLinearNormalisation,
  assertLinearScrub,
  assertLinearWork,
  measureWork,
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
 * - extra work the counts cannot see (inside V8's regular-expression engine, or an array scanned
 *   where the real code looks up a set), whose counts match the real implementation's, caught by
 *   the timing: calibrated for the normaliser and scrubber, a growth rate for the log hook.
 * Inputs are 16 KiB (8 KiB for the timed plants, which are timed up to six times), not the quarter
 * mebibyte of the real tests, so a plant fails in about a second instead of minutes; the bounds are
 * relative to input length, so they bite at any size. At 8 KiB a timed plant costs about 2,000
 * calibration passes against an allowance of 400. No bound here is a wall-clock budget: every
 * timing compares CPU time against other CPU time in the same process (M1-17).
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
 * Planted, a test-only copy of the log hook whose taken keys are an array searched with `includes`
 * instead of a set (the swap the M2-20 review named). Numbering still resumes where it left off, so
 * every count matches the real hook's; only the comparisons, which nothing counts, are quadratic.
 */
function arrayScanningLineRedactor(line: string, meter: WorkMeter): string {
  const parsed: unknown = JSON.parse(line);
  if (typeof parsed !== 'object' || parsed === null) {
    throw new TypeError('the planted redactor only takes a serialised object');
  }
  const taken: string[] = [];
  const nextDuplicateNumberByKey = new Map<string, number>();
  const numberedEntries = Object.entries(parsed).map(([key, value]): readonly [string, unknown] => {
    meter.count('record-value', 1);
    const scrubbedKey = scrubStreetAddresses(key, meter);
    if (!taken.includes(scrubbedKey)) {
      taken.push(scrubbedKey);
      return [scrubbedKey, value];
    }
    for (
      let duplicateNumber = nextDuplicateNumberByKey.get(scrubbedKey) ?? FIRST_DUPLICATE_KEY_NUMBER;
      ;
      duplicateNumber += 1
    ) {
      meter.count('duplicate-key-probe', 1);
      const spelling = `${scrubbedKey} (${duplicateNumber})`;
      if (!taken.includes(spelling)) {
        taken.push(spelling);
        nextDuplicateNumberByKey.set(scrubbedKey, duplicateNumber + 1);
        return [spelling, value];
      }
    }
  });
  return `${JSON.stringify(Object.fromEntries(numberedEntries))}\n`;
}

/** A serialised record of `keyCount` keys that all scrub to the placeholder. */
function addressKeyedLineOf(keyCount: number): string {
  return JSON.stringify(
    Object.fromEntries(
      Array.from({ length: keyCount }, (_, index) => [`${index + 1} Main St`, index]),
    ),
  );
}

/**
 * Enough same-text keys that restarting tries about half a million spellings, thirty times the
 * bound for a line of this length, in a fraction of a second.
 */
const SAME_TEXT_KEY_COUNT = 1_000;
const addressKeyedLine = addressKeyedLineOf(SAME_TEXT_KEY_COUNT);
/**
 * The array-scanning plant is caught by its growth rate (CPU per code unit of the whole line against
 * its leading eighth), which needs its quadratic comparisons to outweigh its linear scrubbing at the
 * whole line's size. At 4,000 keys they do several times over: on a laptop (2026-12-22) the plant
 * measures a growth of about 5 against an allowance of 2, failing at once, in about half a second;
 * the real hook on the same line about 1. (The calibrated allowance it replaced needed 16,000 keys
 * and about 20 s alone, 70 s under load, to fail it.)
 */
const ARRAY_SCAN_KEY_COUNT = 4_000;
const largeAddressKeyedLine = addressKeyedLineOf(ARRAY_SCAN_KEY_COUNT);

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

  it('fail the quarter-mebibyte run shape of text-normalisation.test.ts fast, on its prefix', () => {
    const runs = `${'\\'.repeat(8_191)}x`.repeat(32);
    expect(() => assertLinearNormalisation(normalisedViews, runs)).not.toThrow();
    // Fails on the 16 KiB prefix: the error names the prefix's length, not the whole shape's.
    expect(() => assertLinearNormalisation(backtrackingNormaliser, runs)).toThrow(
      /work on 16384 code units took .* over the allowance/,
    );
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
    // The counts alone catch it, whatever the timing does…
    const work = measureWork((meter) => restartingLineRedactor(addressKeyedLine, meter));
    expect(() => assertLinearWork(work, addressKeyedLine.length)).toThrow(/duplicate-key-probe/);
    // …and so does the whole assertion the logger test uses.
    expect(() => assertLinearLineRedaction(restartingLineRedactor, addressKeyedLine)).toThrow(
      LinearBoundExceededError,
    );
  });

  it('pass the real log hook on many same-text keys', () => {
    expect(() =>
      assertLinearLineRedaction(redactSerializedLogLine, largeAddressKeyedLine),
    ).not.toThrow();
  });

  it('fail a log hook that keeps taken keys in an array (timed growth rate: its counts are linear)', () => {
    // Its counts are linear (shown on the small line: they do not depend on size), so only the
    // timing can catch it.
    const work = measureWork((meter) => arrayScanningLineRedactor(addressKeyedLine, meter));
    expect(() => assertLinearWork(work, addressKeyedLine.length)).not.toThrow();
    expect(work['duplicate-key-probe']).toBe(SAME_TEXT_KEY_COUNT - 1);
    expect(() =>
      assertLinearLineRedaction(arrayScanningLineRedactor, largeAddressKeyedLine),
    ).toThrow(/grew superlinearly .* over the allowance/);
  });

  it('plants a redactor that still redacts, so only its cost is wrong', () => {
    const redacted = restartingLineRedactor(addressKeyedLine, NO_WORK_METER);
    expect(redacted).not.toContain('Main St');
    expect(redacted).toContain(`${REDACTED_ADDRESS_PLACEHOLDER} (${SAME_TEXT_KEY_COUNT})`);
  });
});
