import {
  assertWithinCalibratedLinearTime,
  LinearBoundExceededError,
} from '../../testing/calibrated-linear-time.js';
import {
  assertLinearScaling,
  LINEAR_SCALING_GROWTH_ALLOWANCE,
} from '../../testing/linear-scaling.js';
import { MAX_NORMALISATION_ROUNDS, type NormalisedView } from '../text-normalisation.js';
import {
  createWorkTally,
  NO_WORK_METER,
  WORK_OPERATIONS,
  type WorkMeter,
  type WorkOperation,
  type WorkTotals,
} from '../work-meter.js';

/**
 * Machine-independent cost assertions for the redaction safety net (M2-20). Not exported from the
 * package index.
 *
 * Two kinds, because the work has two kinds of cost:
 * - Work our own code does (decoding rounds, code units mapped, pattern passes and the code units
 *   handed to them, values visited, duplicate-key spellings tried) is counted through a
 *   {@link WorkMeter} and held to a linear bound in the input length: {@link assertLinearWork}.
 *   Counts are exact and identical on every machine and under any load.
 * - Work inside V8's regular-expression engine (backtracking) or a built-in such as
 *   `Array.prototype.includes` cannot be counted without rewriting it, so it is timed instead,
 *   never against a fixed budget. Normalisation and scrubbing are held to a calibrated relative
 *   timing:
 *   {@link assertWithinCalibratedLinearTime} times a linear pattern pass of known cost over an input
 *   of the same length in the same process, in CPU time, and requires the work to cost at most a
 *   generous multiple of it. Load from other processes barely moves CPU time; a quadratic
 *   regression is thousands of times over at these sizes. Log-line redaction is held to a growth
 *   rate instead ({@link assertLinearLineRedaction}): its uncounted cost is cheap per operation, so
 *   a calibrated allowance only caught it on very large lines.
 * The absolute millisecond figures these replaced live on in `just bench-logging`.
 *
 * The assertions take the implementation under test as a parameter: the logging tests pass the real
 * normaliser, scrubber and log-line redactor, and `linear-work.mutation.test.ts` passes planted
 * quadratic ones to prove the same assertions fail on them.
 */

/**
 * The most of each operation allowed per code unit of input. Derived from the implementation's own
 * guarantees, with no slack needed because counts do not vary:
 * - at most two decoding rounds, each writing no more code units than its input and visiting at most
 *   one sequence per input code unit, so 2 per code unit for code units and sequences;
 * - a pattern pass over the original and one over each of at most two views, so 3 passes per string
 *   and 3 code units scanned per input code unit;
 * - a decoding round only runs on a string that has a sequence, so at most 2 rounds per code unit;
 * - every value and every duplicate-key spelling of a log record takes at least one code unit of the
 *   serialised line, so 1 per code unit.
 * A quadratic regression on a 16 KiB input is already thousands of times over these.
 */
export const LINEAR_WORK_PER_INPUT_CODE_UNIT: Readonly<Record<WorkOperation, number>> = {
  'normalisation-round': 2,
  'normalisation-code-unit': 2,
  'normalisation-sequence': 2,
  'pattern-pass': 3,
  'pattern-pass-code-unit': 3,
  'record-value': 1,
  'duplicate-key-probe': 1,
};

/** The totals of the work `run` reports to the meter it is given. */
export function measureWork(run: (meter: WorkMeter) => unknown): WorkTotals {
  const tally = createWorkTally();
  run(tally.meter);
  return tally.totals();
}

/**
 * Throws a {@link LinearBoundExceededError} naming every operation whose total exceeds
 * {@link LINEAR_WORK_PER_INPUT_CODE_UNIT} times `inputLength`.
 */
export function assertLinearWork(totals: WorkTotals, inputLength: number): void {
  const violations = WORK_OPERATIONS.flatMap((operation) => {
    const perCodeUnit = LINEAR_WORK_PER_INPUT_CODE_UNIT[operation];
    const total = totals[operation];
    const allowed = perCodeUnit * inputLength;
    return total > allowed ? [`${operation}: ${total} > ${perCodeUnit} × ${inputLength}`] : [];
  });
  if (violations.length > 0) {
    throw new LinearBoundExceededError(
      `work is not linear in an input of ${inputLength} code units: ${violations.join('; ')}`,
    );
  }
}

/** The normaliser's shape: `normalisedViews`, or a planted regression of it. */
export type MeteredNormaliser = (text: string, meter: WorkMeter) => readonly NormalisedView[];

/** The scrubber's shape: `scrubStreetAddresses`, or a planted regression of it. */
export type MeteredScrubber = (text: string, meter: WorkMeter) => string;

/** The log hook's shape: `redactSerializedLogLine`, or a planted regression of it. */
export type MeteredLineRedactor = (line: string, meter: WorkMeter) => string;

/** A scrub of the original and of each normalised view: the most pattern passes one string gets. */
export const MAX_PATTERN_PASSES_PER_STRING = 1 + MAX_NORMALISATION_ROUNDS;

/**
 * How much of a long input is timed first, on its own. A quadratic regression on a quarter
 * mebibyte runs for minutes inside one synchronous call, which no test timeout can interrupt; on
 * 16 KiB it fails the calibrated timing in well under a second, before the full-size runs start.
 */
export const PREFIX_PROBE_LENGTH = 16 * 1_024;

/** Times `run` on the first {@link PREFIX_PROBE_LENGTH} code units of a longer `text`. */
function assertPrefixWithinCalibratedLinearTime(
  run: (text: string) => unknown,
  text: string,
): void {
  if (text.length > PREFIX_PROBE_LENGTH) {
    const prefix = text.slice(0, PREFIX_PROBE_LENGTH);
    assertWithinCalibratedLinearTime(() => run(prefix), prefix.length);
  }
}

/** Throws a {@link LinearBoundExceededError} when `total` of `operation` exceeds `limit`. */
function assertAtMost(operation: WorkOperation, total: number, limit: number): void {
  if (total > limit) {
    throw new LinearBoundExceededError(`${operation}: ${total} > ${limit} for one string`);
  }
}

/**
 * Normalises `text` with `normalise`, holding it to linear work: at most
 * {@link MAX_NORMALISATION_ROUNDS} rounds, no more code units written than rounds × input, the
 * per-code-unit bounds, and the calibrated time (of a prefix first, then of the whole). Returns the
 * views.
 */
export function assertLinearNormalisation(
  normalise: MeteredNormaliser,
  text: string,
): readonly NormalisedView[] {
  assertPrefixWithinCalibratedLinearTime((prefix) => normalise(prefix, NO_WORK_METER), text);
  let views: readonly NormalisedView[] = [];
  const work = measureWork((meter) => {
    views = normalise(text, meter);
  });
  assertAtMost('normalisation-round', work['normalisation-round'], MAX_NORMALISATION_ROUNDS);
  // A round writes no more code units than its input, which is never longer than the original.
  assertAtMost(
    'normalisation-code-unit',
    work['normalisation-code-unit'],
    work['normalisation-round'] * text.length,
  );
  assertLinearWork(work, text.length);
  assertWithinCalibratedLinearTime(() => normalise(text, NO_WORK_METER), text.length);
  return views;
}

/**
 * Scrubs `text` with `scrub`, holding it to linear work: at most
 * {@link MAX_PATTERN_PASSES_PER_STRING} pattern passes, each over at most the input's length, the
 * per-code-unit bounds, and the calibrated time (of a prefix first, then of the whole). Returns the
 * scrubbed text.
 */
export function assertLinearScrub(scrub: MeteredScrubber, text: string): string {
  assertPrefixWithinCalibratedLinearTime((prefix) => scrub(prefix, NO_WORK_METER), text);
  let scrubbed = '';
  const work = measureWork((meter) => {
    scrubbed = scrub(text, meter);
  });
  assertAtMost('pattern-pass', work['pattern-pass'], MAX_PATTERN_PASSES_PER_STRING);
  assertAtMost(
    'pattern-pass-code-unit',
    work['pattern-pass-code-unit'],
    MAX_PATTERN_PASSES_PER_STRING * text.length,
  );
  assertLinearWork(work, text.length);
  assertWithinCalibratedLinearTime(() => scrub(text, NO_WORK_METER), text.length);
  return scrubbed;
}

/**
 * How much smaller the line {@link assertLinearLineRedaction} times against the whole one is: its
 * leading eighth of top-level entries. Large enough that a quadratic term the whole line is
 * dominated by measures several times {@link LINEAR_SCALING_GROWTH_ALLOWANCE}; small enough that
 * the small line still has enough entries to time.
 */
export const LINE_SCALING_RATIO = 8;

/**
 * The serialised record made of the leading `1 / LINE_SCALING_RATIO` of `line`'s top-level entries,
 * the same shape at a fraction of the length. Throws a `TypeError` (a programmer error) unless `line`
 * is a serialised object of at least {@link LINE_SCALING_RATIO} entries: a record cannot be cut short
 * any other way and stay JSON.
 */
export function leadingFractionOfLine(line: string): string {
  const parsed: unknown = JSON.parse(line);
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new TypeError('a growth-rate timing of a log line needs a serialised object');
  }
  const entries = Object.entries(parsed);
  if (entries.length < LINE_SCALING_RATIO) {
    throw new TypeError(
      `a growth-rate timing of a log line needs at least ${LINE_SCALING_RATIO} top-level entries, got ${entries.length}`,
    );
  }
  return JSON.stringify(
    Object.fromEntries(entries.slice(0, Math.ceil(entries.length / LINE_SCALING_RATIO))),
  );
}

/**
 * Redacts a serialised log line with `redactLine`, holding the counted work to the per-code-unit
 * bounds of the line's length and its growth rate to linear. Returns the counted work, for tighter
 * assertions by the caller. Timed as well as counted, because not every cost is counted: a set of
 * taken keys turned into an array scanned with `includes` tries no more spellings but compares
 * quadratically. The timing is a growth rate, not an allowance (M1-17): the CPU per code unit of the
 * whole line against that of its leading eighth ({@link leadingFractionOfLine}), in the same
 * process, which load does not move. A calibrated allowance generous enough for every real input
 * needed 16,000 keys and tens of seconds to catch the array; the growth rate catches it at 4,000 in
 * well under a second. Timed first, so a regression fails before the counted run repeats its cost.
 */
export function assertLinearLineRedaction(
  redactLine: MeteredLineRedactor,
  line: string,
): WorkTotals {
  const smallLine = leadingFractionOfLine(line);
  assertLinearScaling(
    { run: () => redactLine(smallLine, NO_WORK_METER), inputLength: smallLine.length },
    { run: () => redactLine(line, NO_WORK_METER), inputLength: line.length },
  );
  const work = measureWork((meter) => redactLine(line, meter));
  assertLinearWork(work, line.length);
  return work;
}
