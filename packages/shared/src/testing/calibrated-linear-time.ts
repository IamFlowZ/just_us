/**
 * Calibrated relative timing for tests that must show work is linear in its input without an
 * absolute wall-clock budget (M2-20). An absolute budget fails whenever the machine is busy; this
 * times the work against a linear pattern pass of known cost over an input of the same length, in
 * the same process and in CPU time, and allows a generous multiple of it. Use it only where the work
 * cannot be counted (inside V8's regular-expression engine, a parser's inner loops); count
 * operations where they can be (see `packages/shared/src/logging/work-meter.ts`).
 */

import { JustUsError, SHARED_ERROR_CODES } from '../errors/just-us-error.js';

/** Thrown when counted or timed work exceeds its linear bound. */
export class LinearBoundExceededError extends JustUsError<
  typeof SHARED_ERROR_CODES.TEST_LINEAR_BOUND_EXCEEDED
> {
  constructor(message: string, context?: Readonly<Record<string, unknown>>) {
    super({ code: SHARED_ERROR_CODES.TEST_LINEAR_BOUND_EXCEEDED, message, context });
  }
}

/**
 * How many times the CPU time of one calibration pass the work may cost. Measured on a laptop
 * (2026-12-20), the costliest shapes tested are the adversarial ones in the log redaction tests
 * (`redaction.test.ts`: the address pattern's huge alternation against near-addresses), at about 100
 * passes, steady under load; the quarter-mebibyte lines cost 10 to 20. 400 leaves four times the
 * worst for garbage collection and other hardware. A quadratic regression is far over even on a
 * small input: the planted ones in `linear-work.mutation.test.ts` cost about 2,000 passes at 8 KiB,
 * and the ratio doubles with every doubling of the input.
 */
export const CALIBRATED_TIME_FACTOR = 400;

/**
 * The allowance never drops below this, so the clock's resolution and fixed per-call costs cannot
 * fail a small input whose calibration pass takes microseconds. Only ever loosens the bound.
 */
export const CALIBRATED_TIME_FLOOR_MS = 25;

/**
 * Rounds of (calibration, work) tried, interleaved; the bound holds as soon as the fastest work so
 * far is within the allowance of the fastest calibration so far, so a quiet machine needs one round.
 */
export const CALIBRATION_ROUNDS = 5;

/**
 * Work over this multiple of the allowance fails at once, without the retry rounds: noise in CPU time
 * is a few per cent, so four times over is a regression, and a quadratic one gets slower with every
 * retry (the reviewer measured a 256 KiB run of backslashes at about 100 s per run unguarded).
 */
export const CLEARLY_OVER_ALLOWANCE_MULTIPLE = 4;

/** Calibration passes per round, averaged, so one pass's cost is well above the clock's resolution. */
const CALIBRATION_PASSES_PER_ROUND = 8;

/** The calibration input: words and spaces, the shape the address pattern mostly sees. */
const CALIBRATION_WORD = 'calibrate ';
/** One linear pass with a callback per match, the way the redactor runs its own patterns. */
const CALIBRATION_PATTERN = /\S+/g;

const MICROSECONDS_PER_MILLISECOND = 1_000;

/** The outcome of a calibrated timing, in milliseconds of this process's CPU time. */
export interface CalibratedTiming {
  readonly fastestWorkCpuMs: number;
  /** One calibration pass. */
  readonly fastestCalibrationCpuMs: number;
  readonly allowedCpuMs: number;
}

/**
 * Milliseconds of this process's CPU time (user and system) that `work` takes, once. CPU time, not
 * wall-clock time: other processes on a loaded machine pre-empt a long run more often than a short
 * one, which skewed a wall-clock ratio by 2.5 times under load, while CPU time stays put.
 */
function cpuMs(work: () => unknown): number {
  const startedAt = process.cpuUsage();
  work();
  const used = process.cpuUsage(startedAt);
  return (used.user + used.system) / MICROSECONDS_PER_MILLISECOND;
}

/**
 * Times `work` against a linear calibration pass over `inputLength` code units, in this process's
 * CPU time, for up to {@link CALIBRATION_ROUNDS} interleaved rounds, stopping at the first round
 * within the allowance (`max(CALIBRATED_TIME_FACTOR × one pass, CALIBRATED_TIME_FLOOR_MS)`), or at
 * once when the work is over {@link CLEARLY_OVER_ALLOWANCE_MULTIPLE} times it. Never an absolute
 * limit: only the floor is in milliseconds, and it only loosens the bound.
 */
export function timeAgainstLinearCalibration(
  work: () => unknown,
  inputLength: number,
): CalibratedTiming {
  const calibrationText = CALIBRATION_WORD.repeat(
    Math.ceil(inputLength / CALIBRATION_WORD.length),
  ).slice(0, inputLength);
  const calibrate = (): void => {
    for (let pass = 0; pass < CALIBRATION_PASSES_PER_ROUND; pass += 1) {
      calibrationText.replace(CALIBRATION_PATTERN, (word) => word);
    }
  };
  const allowanceFor = (calibrationCpuMs: number): number =>
    Math.max(CALIBRATED_TIME_FACTOR * calibrationCpuMs, CALIBRATED_TIME_FLOOR_MS);
  let timing: CalibratedTiming = {
    fastestWorkCpuMs: Number.POSITIVE_INFINITY,
    fastestCalibrationCpuMs: Number.POSITIVE_INFINITY,
    allowedCpuMs: 0,
  };
  for (let round = 0; round < CALIBRATION_ROUNDS; round += 1) {
    const fastestCalibrationCpuMs = Math.min(
      timing.fastestCalibrationCpuMs,
      cpuMs(calibrate) / CALIBRATION_PASSES_PER_ROUND,
    );
    const fastestWorkCpuMs = Math.min(timing.fastestWorkCpuMs, cpuMs(work));
    timing = {
      fastestWorkCpuMs,
      fastestCalibrationCpuMs,
      allowedCpuMs: allowanceFor(fastestCalibrationCpuMs),
    };
    if (
      timing.fastestWorkCpuMs <= timing.allowedCpuMs ||
      timing.fastestWorkCpuMs > CLEARLY_OVER_ALLOWANCE_MULTIPLE * timing.allowedCpuMs
    ) {
      return timing;
    }
  }
  return timing;
}

/**
 * Throws a {@link LinearBoundExceededError} when `work` costs more than the calibrated allowance
 * for an input of `inputLength` code units (see {@link timeAgainstLinearCalibration}).
 */
export function assertWithinCalibratedLinearTime(work: () => unknown, inputLength: number): void {
  const timing = timeAgainstLinearCalibration(work, inputLength);
  if (timing.fastestWorkCpuMs > timing.allowedCpuMs) {
    throw new LinearBoundExceededError(
      `work on ${inputLength} code units took ${timing.fastestWorkCpuMs.toFixed(2)} ms of CPU, ` +
        `over the allowance of ${timing.allowedCpuMs.toFixed(2)} ms (${CALIBRATED_TIME_FACTOR} × ` +
        `a linear calibration pass of ${timing.fastestCalibrationCpuMs.toFixed(3)} ms, floor ` +
        `${CALIBRATED_TIME_FLOOR_MS} ms)`,
      { inputLength, ...timing },
    );
  }
}
