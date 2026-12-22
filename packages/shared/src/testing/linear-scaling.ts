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
 */
export const LINEAR_SCALING_GROWTH_ALLOWANCE = 2;

/**
 * Growth over this fails at once, without the retry rounds: noise in CPU time is a few per cent,
 * and a garbage collection inside one large run at most doubles it, so twice the allowance is a
 * regression.
 */
export const CLEARLY_SUPERLINEAR_GROWTH = 2 * LINEAR_SCALING_GROWTH_ALLOWANCE;

/**
 * Rounds of (small, large) tried, interleaved; the bound holds as soon as the fastest large run so
 * far is within the allowance of the fastest small runs so far, so a quiet machine needs one round.
 */
export const SCALING_ROUNDS = 5;

/**
 * The least CPU time one timed sample should cover: a large run faster than this (measured once,
 * untimed, which also warms the JIT) is repeated until the sample reaches it, and the small run
 * proportionally, so the clock's resolution and the scheduler's slices are a small part of every
 * sample. A 5 ms sample measured growths from 0.2 to 1.9 for linear work; a 25 ms one stays near 1.
 */
export const SCALING_SAMPLE_TARGET_CPU_MS = 25;

/** The most times one sample repeats the large run, however fast it is. */
export const SCALING_MAXIMUM_LARGE_REPETITIONS = 1_000;

/** A floor on the warm-up measurement, so a run too fast for the clock cannot divide by zero. */
const SCALING_WARM_UP_FLOOR_CPU_MS = 0.001;

const MICROSECONDS_PER_MILLISECOND = 1_000;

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
}

/** Milliseconds of this process's CPU time (user and system) that `work` takes, once. */
function cpuMs(work: () => unknown): number {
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
 * Times `large` (repeated up to {@link SCALING_SAMPLE_TARGET_CPU_MS} per sample) and `small` (repeated
 * so the code units it covers match the large sample's), interleaved, in this process's CPU time, for up to
 * {@link SCALING_ROUNDS} rounds, stopping at the first round within
 * {@link LINEAR_SCALING_GROWTH_ALLOWANCE} or at once over {@link CLEARLY_SUPERLINEAR_GROWTH}.
 * Throws a `RangeError` (a programmer error) unless `small` is strictly shorter than `large` and
 * neither is empty.
 */
export function timeLinearScaling(small: ScalingProbe, large: ScalingProbe): ScalingTiming {
  if (small.inputLength <= 0 || large.inputLength <= small.inputLength) {
    throw new RangeError(
      `a growth-rate timing needs 0 < small < large input lengths, got ${small.inputLength} and ${large.inputLength}`,
    );
  }
  const warmUpCpuMs = Math.max(cpuMs(large.run), SCALING_WARM_UP_FLOOR_CPU_MS);
  const largeRepetitions = Math.min(
    SCALING_MAXIMUM_LARGE_REPETITIONS,
    Math.max(1, Math.ceil(SCALING_SAMPLE_TARGET_CPU_MS / warmUpCpuMs)),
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
  };
  for (let round = 0; round < SCALING_ROUNDS; round += 1) {
    const fastestSmallCpuMs = Math.min(timing.fastestSmallCpuMs, cpuMs(runSmallSample));
    const fastestLargeCpuMs = Math.min(timing.fastestLargeCpuMs, cpuMs(runLargeSample));
    timing = {
      fastestSmallCpuMs,
      smallRepetitions,
      fastestLargeCpuMs,
      largeRepetitions,
      growth: growthOf(fastestSmallCpuMs, fastestLargeCpuMs),
    };
    if (isWithinGrowthAllowance(timing) || timing.growth > CLEARLY_SUPERLINEAR_GROWTH) {
      return timing;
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
export function assertLinearScaling(small: ScalingProbe, large: ScalingProbe): void {
  const timing = timeLinearScaling(small, large);
  if (!isWithinGrowthAllowance(timing)) {
    throw new LinearBoundExceededError(
      `work grew superlinearly from ${small.inputLength} to ${large.inputLength} code units: ` +
        `${timing.growth.toFixed(2)} times the CPU per code unit, over the allowance of ` +
        `${LINEAR_SCALING_GROWTH_ALLOWANCE} (large ${timing.fastestLargeCpuMs.toFixed(2)} ms for ` +
        `${timing.largeRepetitions} runs; ` +
        `small ${timing.fastestSmallCpuMs.toFixed(2)} ms for ${timing.smallRepetitions} runs)`,
      { smallInputLength: small.inputLength, largeInputLength: large.inputLength, ...timing },
    );
  }
}
