/**
 * Growth-rate timing for tests that must show work is linear in its input where the work cannot be
 * counted (M1-17). Instead of holding the work to an allowance derived from some other code's cost
 * (`assertWithinCalibratedLinearTime` in `calibrated-linear-time.ts`), this times the same
 * work on a small input and on a large one of the same shape, in the same process and in CPU time,
 * and compares the cost per code unit. Linear work costs the same per code unit at both sizes; a
 * quadratic term costs more per code unit the larger the input, by up to the ratio of the sizes.
 *
 * Load from other processes slows both sizes alike, and the two are timed interleaved, so the ratio
 * does not move with load; nor does it depend on how fast the machine is. Use it where the costly
 * part is cheap per operation but quadratic, so a calibrated allowance generous enough for every
 * real input would need a very large input (and a long run) before the regression showed.
 */

import { LinearBoundExceededError } from './calibrated-linear-time.js';

/** One size of the work: a run over an input, and that input's length in code units. */
export interface ScalingProbe {
  readonly run: () => unknown;
  readonly inputLength: number;
}

/**
 * How many times the CPU cost per code unit at the small size the large size may cost. Linear work
 * measures about 1 (0.7 to 1.3 on a laptop, 2026-12-22, steady under a six-process CPU load); a
 * quadratic term that dominates at the large size measures up to the ratio of the sizes (the
 * array-scanning plant in `linear-work.mutation.test.ts` measures about 5 at a ratio of 8).
 * Sensitivity at a size ratio of 8 (M1-17 review, 2026-12-22): a quadratic term on about a quarter of
 * the input is caught reliably, on an eighth about half the time; an n log n term cannot be caught at
 * all (its growth is at most about 1.33), which is accepted: the regressions guarded against are
 * quadratic.
 */
export const LINEAR_SCALING_GROWTH_ALLOWANCE = 2;

/**
 * Growth over this in {@link CLEARLY_SUPERLINEAR_ROUNDS} rounds fails without the remaining retry
 * rounds. One round is not enough: a single round's growth for the real log hook at 1,000 keys was
 * measured from 0.81 to 2.47 (a garbage collection or a scheduler slice inside one large sample), so
 * one noisy round can land far from 1; the fastest of two rounds both over twice the allowance is a
 * regression.
 */
export const CLEARLY_SUPERLINEAR_GROWTH = 2 * LINEAR_SCALING_GROWTH_ALLOWANCE;

/** How many rounds must exceed {@link CLEARLY_SUPERLINEAR_GROWTH} before failing early. */
export const CLEARLY_SUPERLINEAR_ROUNDS = 2;

/**
 * Rounds of (small, large) tried, interleaved; the bound holds as soon as the fastest large run so
 * far is within the allowance of the fastest small runs so far, so a quiet machine needs one round.
 */
export const SCALING_ROUNDS = 5;

/**
 * The least CPU time one timed sample should cover: a large run faster than this (measured once
 * after both sizes have run once untimed, so JIT compilation is not in the measurement) is repeated until the sample reaches it, and the small run
 * proportionally, so the clock's resolution and the scheduler's slices are a small part of every
 * sample. A 5 ms sample measured growths from 0.2 to 1.9 for linear work; a 25 ms one stays near 1.
 */
export const SCALING_SAMPLE_TARGET_CPU_MS = 25;

/** The most times one sample repeats the large run, however fast it is. */
export const SCALING_MAXIMUM_LARGE_REPETITIONS = 1_000;

/**
 * A floor on every measurement, so a run too fast for the clock's granularity (which reports tens
 * of microseconds at a time) cannot divide by zero.
 */
export const SCALING_CPU_FLOOR_MS = 0.001;

const MICROSECONDS_PER_MILLISECOND = 1_000;

/** Measures the milliseconds of CPU time `work` takes, once; it must run `work` exactly once. */
export type CpuClock = (work: () => unknown) => number;

/** Options for {@link timeLinearScaling} and {@link assertLinearScaling}. */
export interface LinearScalingOptions {
  /** The CPU clock (default: this process's user and system time); injectable for tests. */
  readonly cpuMs?: CpuClock;
}

/** The outcome of a growth-rate timing, in milliseconds of this process's CPU time. */
export interface ScalingTiming {
  /** The small run repeated {@link ScalingTiming.smallRepetitions} times, fastest round. */
  readonly fastestSmallCpuMs: number;
  /** As many small runs as cover the large runs' code units. */
  readonly smallRepetitions: number;
  /** The large run repeated {@link ScalingTiming.largeRepetitions} times, fastest round. */
  readonly fastestLargeCpuMs: number;
  readonly largeRepetitions: number;
  /** CPU per code unit at the large size over CPU per code unit at the small size. */
  readonly growth: number;
  /** How many (small, large) rounds were timed. */
  readonly roundsTimed: number;
}

/** Milliseconds of this process's CPU time (user and system) that `work` takes, once. */
export function processCpuMs(work: () => unknown): number {
  const startedAt = process.cpuUsage();
  work();
  const used = process.cpuUsage(startedAt);
  return (used.user + used.system) / MICROSECONDS_PER_MILLISECOND;
}

/** True when the timing is within {@link LINEAR_SCALING_GROWTH_ALLOWANCE}. */
function isWithinGrowthAllowance(timing: ScalingTiming): boolean {
  return timing.growth <= LINEAR_SCALING_GROWTH_ALLOWANCE;
}

/** Runs `run` `repetitions` times. */
function repeatedly(run: () => unknown, repetitions: number): () => void {
  return () => {
    for (let repetition = 0; repetition < repetitions; repetition += 1) {
      run();
    }
  };
}

/**
 * Runs each size once untimed (JIT compilation), times one large run to size the samples, then times
 * `small` (repeated so the code units it covers match the large sample's) and `large` (repeated up to
 * {@link SCALING_SAMPLE_TARGET_CPU_MS} per sample), interleaved, in CPU time, for up to
 * {@link SCALING_ROUNDS} rounds, stopping at the first round within
 * {@link LINEAR_SCALING_GROWTH_ALLOWANCE} or once {@link CLEARLY_SUPERLINEAR_ROUNDS} rounds are over
 * {@link CLEARLY_SUPERLINEAR_GROWTH}. Throws a `RangeError` (a programmer error) unless `small` is
 * strictly shorter than `large` and neither is empty.
 */
export function timeLinearScaling(
  small: ScalingProbe,
  large: ScalingProbe,
  options: LinearScalingOptions = {},
): ScalingTiming {
  const cpuMs = options.cpuMs ?? processCpuMs;
  const flooredCpuMs = (work: () => unknown): number => Math.max(cpuMs(work), SCALING_CPU_FLOOR_MS);
  if (small.inputLength <= 0 || large.inputLength <= small.inputLength) {
    throw new RangeError(
      `a growth-rate timing needs 0 < small < large input lengths, got ${small.inputLength} and ${large.inputLength}`,
    );
  }
  small.run();
  large.run();
  const sizingCpuMs = flooredCpuMs(large.run);
  const largeRepetitions = Math.min(
    SCALING_MAXIMUM_LARGE_REPETITIONS,
    Math.max(1, Math.ceil(SCALING_SAMPLE_TARGET_CPU_MS / sizingCpuMs)),
  );
  const smallRepetitions = Math.max(
    1,
    Math.round((largeRepetitions * large.inputLength) / small.inputLength),
  );
  const runSmallSample = repeatedly(small.run, smallRepetitions);
  const runLargeSample = repeatedly(large.run, largeRepetitions);
  const growthOf = (smallCpuMs: number, largeCpuMs: number): number =>
    largeCpuMs /
    (largeRepetitions * large.inputLength) /
    (smallCpuMs / (smallRepetitions * small.inputLength));
  let timing: ScalingTiming = {
    fastestSmallCpuMs: Number.POSITIVE_INFINITY,
    smallRepetitions,
    fastestLargeCpuMs: Number.POSITIVE_INFINITY,
    largeRepetitions,
    growth: Number.POSITIVE_INFINITY,
    roundsTimed: 0,
  };
  let clearlySuperlinearRounds = 0;
  for (let round = 0; round < SCALING_ROUNDS; round += 1) {
    const fastestSmallCpuMs = Math.min(timing.fastestSmallCpuMs, flooredCpuMs(runSmallSample));
    const fastestLargeCpuMs = Math.min(timing.fastestLargeCpuMs, flooredCpuMs(runLargeSample));
    timing = {
      fastestSmallCpuMs,
      smallRepetitions,
      fastestLargeCpuMs,
      largeRepetitions,
      growth: growthOf(fastestSmallCpuMs, fastestLargeCpuMs),
      roundsTimed: round + 1,
    };
    if (isWithinGrowthAllowance(timing)) {
      return timing;
    }
    if (timing.growth > CLEARLY_SUPERLINEAR_GROWTH) {
      clearlySuperlinearRounds += 1;
      if (clearlySuperlinearRounds >= CLEARLY_SUPERLINEAR_ROUNDS) {
        return timing;
      }
    }
  }
  return timing;
}

/**
 * Throws a {@link LinearBoundExceededError} when the CPU cost per code unit of `large` exceeds
 * {@link LINEAR_SCALING_GROWTH_ALLOWANCE} times that of `small` (see {@link timeLinearScaling}).
 * Never an absolute limit: only the sample target is in milliseconds, and it only sets how many runs
 * a sample repeats.
 */
export function assertLinearScaling(
  small: ScalingProbe,
  large: ScalingProbe,
  options: LinearScalingOptions = {},
): void {
  const timing = timeLinearScaling(small, large, options);
  if (!isWithinGrowthAllowance(timing)) {
    throw new LinearBoundExceededError(
      `work grew superlinearly from ${small.inputLength} to ${large.inputLength} code units: ` +
        `${timing.growth.toFixed(2)} times the CPU per code unit, over the allowance of ` +
        `${LINEAR_SCALING_GROWTH_ALLOWANCE} (large ${timing.fastestLargeCpuMs.toFixed(2)} ms for ` +
        `${timing.largeRepetitions} runs; ` +
        `small ${timing.fastestSmallCpuMs.toFixed(2)} ms for ${timing.smallRepetitions} runs; ` +
        `${timing.roundsTimed} rounds)`,
      { smallInputLength: small.inputLength, largeInputLength: large.inputLength, ...timing },
    );
  }
}
