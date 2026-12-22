import { describe, expect, it } from 'vitest';
import { LinearBoundExceededError } from './calibrated-linear-time.js';
import {
  assertLinearScaling,
  CLEARLY_SUPERLINEAR_ROUNDS,
  type CpuClock,
  LINEAR_SCALING_GROWTH_ALLOWANCE,
  SCALING_CPU_FLOOR_MS,
  SCALING_MAXIMUM_LARGE_REPETITIONS,
  SCALING_ROUNDS,
  type ScalingProbe,
  timeLinearScaling,
} from './linear-scaling.js';

/**
 * The growth-rate timing: its repetition and round arithmetic against a scripted fake clock
 * (deterministic), and its verdicts on real work of known shape, a linear pass and a quadratic pair
 * loop over arrays of numbers. Both sizes run in milliseconds, so this file stays fast; the sizes differ by
 * eight times, the ratio the log-line assertion uses.
 */

const SIZE_RATIO = 8;

/**
 * A fake CPU clock: runs the work it is given, as the real one does, and reports the next scripted
 * number of milliseconds. The order is the timing's: the sizing large run, then (small sample, large
 * sample) per round. Running out of script is a test error.
 */
function scriptedCpuClock(script: readonly number[]): {
  readonly cpuMs: CpuClock;
  readonly remaining: () => number;
} {
  let next = 0;
  return {
    cpuMs: (work) => {
      work();
      const reading = script[next];
      if (reading === undefined) {
        throw new Error(`the scripted clock ran out after ${script.length} readings`);
      }
      next += 1;
      return reading;
    },
    remaining: () => script.length - next,
  };
}

type ProbeName = 'small' | 'large';

/** Probes that do nothing but count their runs. */
function invocationCounter(): {
  readonly probe: (name: ProbeName, inputLength: number) => ScalingProbe;
  readonly counts: () => Readonly<Record<ProbeName, number>>;
} {
  const runsByName = new Map<ProbeName, number>();
  return {
    probe: (name, inputLength) => ({
      run: () => runsByName.set(name, (runsByName.get(name) ?? 0) + 1),
      inputLength,
    }),
    counts: () => ({ small: runsByName.get('small') ?? 0, large: runsByName.get('large') ?? 0 }),
  };
}
const LINEAR_LARGE_LENGTH = 1_048_576;
const QUADRATIC_LARGE_LENGTH = 4_096;

const numbersOf = (length: number): readonly number[] =>
  Array.from({ length }, (_, index) => index % 97);

/** One pass: linear. Returns the sum so the work cannot be optimised away. */
function sumOf(numbers: readonly number[]): number {
  let sum = 0;
  for (const value of numbers) {
    sum += value;
  }
  return sum;
}

/** Every pair: quadratic. */
function pairwiseEqualCount(numbers: readonly number[]): number {
  let equalPairs = 0;
  for (let left = 0; left < numbers.length; left += 1) {
    for (let right = left + 1; right < numbers.length; right += 1) {
      if (numbers[left] === numbers[right]) {
        equalPairs += 1;
      }
    }
  }
  return equalPairs;
}

function probesOf(
  work: (numbers: readonly number[]) => number,
  largeLength: number,
): readonly [ScalingProbe, ScalingProbe] {
  const small = numbersOf(largeLength / SIZE_RATIO);
  const large = numbersOf(largeLength);
  return [
    { run: () => work(small), inputLength: small.length },
    { run: () => work(large), inputLength: large.length },
  ];
}

describe('timeLinearScaling', () => {
  it('measures linear work near 1, within the allowance', () => {
    const [small, large] = probesOf(sumOf, LINEAR_LARGE_LENGTH);
    const timing = timeLinearScaling(small, large);
    expect(timing.growth).toBeLessThanOrEqual(LINEAR_SCALING_GROWTH_ALLOWANCE);
    // The small sample covers as many code units as the large one.
    expect(timing.smallRepetitions).toBe(timing.largeRepetitions * SIZE_RATIO);
  });

  it('measures quadratic work several times the allowance', () => {
    const [small, large] = probesOf(pairwiseEqualCount, QUADRATIC_LARGE_LENGTH);
    expect(timeLinearScaling(small, large).growth).toBeGreaterThan(LINEAR_SCALING_GROWTH_ALLOWANCE);
  });

  it('warms up each size once untimed, then sizes samples from one timed large run', () => {
    const counter = invocationCounter();
    const clock = scriptedCpuClock([5, 10, 10]);
    const timing = timeLinearScaling(counter.probe('small', 1), counter.probe('large', 2), {
      cpuMs: clock.cpuMs,
    });
    // ceil(25 ms target / 5 ms) = 5 large runs per sample; 5 × 2 / 1 = 10 small runs.
    expect(timing.largeRepetitions).toBe(5);
    expect(timing.smallRepetitions).toBe(10);
    expect(timing.growth).toBe(1);
    expect(timing.roundsTimed).toBe(1);
    // Warm-up 1 + 1, sizing 1 large, one round of 10 small and 5 large.
    expect(counter.counts()).toEqual({ small: 11, large: 7 });
    expect(clock.remaining()).toBe(0);
  });

  it('repeats a run too fast for the clock up to the cap, without dividing by zero', () => {
    const counter = invocationCounter();
    const timing = timeLinearScaling(counter.probe('small', 1), counter.probe('large', 2), {
      cpuMs: scriptedCpuClock([0, 0, 0]).cpuMs,
    });
    expect(timing.largeRepetitions).toBe(SCALING_MAXIMUM_LARGE_REPETITIONS);
    expect(timing.smallRepetitions).toBe(2 * SCALING_MAXIMUM_LARGE_REPETITIONS);
    // Both samples floored to the same value: growth (floor / 2,000 units) / (floor / 2,000 units).
    expect(timing.growth).toBe(1);
    expect(SCALING_CPU_FLOOR_MS).toBeGreaterThan(0);
  });

  it('keeps the fastest sample of each size across rounds', () => {
    // Sizing 25 ms (1 large run, 8 small). Round 1: growth 3 (retry); round 2: a faster large
    // sample makes it 1.5 (pass).
    const clock = scriptedCpuClock([25, 10, 30, 12, 15]);
    const timing = timeLinearScaling(
      { run: () => undefined, inputLength: 1 },
      { run: () => undefined, inputLength: 8 },
      { cpuMs: clock.cpuMs },
    );
    expect(timing).toMatchObject({
      fastestSmallCpuMs: 10,
      fastestLargeCpuMs: 15,
      growth: 1.5,
      roundsTimed: 2,
    });
    expect(clock.remaining()).toBe(0);
  });

  it('fails early only after two rounds clearly over, not on one noisy round', () => {
    // Round 1 clearly over (growth 5), round 2 within (growth 1): passes in two rounds.
    const noisy = timeLinearScaling(
      { run: () => undefined, inputLength: 1 },
      { run: () => undefined, inputLength: 8 },
      { cpuMs: scriptedCpuClock([25, 10, 50, 10, 10]).cpuMs },
    );
    expect(noisy).toMatchObject({ growth: 1, roundsTimed: 2 });
    // Two rounds clearly over: stops after round 2 of SCALING_ROUNDS.
    const superlinear = timeLinearScaling(
      { run: () => undefined, inputLength: 1 },
      { run: () => undefined, inputLength: 8 },
      { cpuMs: scriptedCpuClock([25, 10, 50, 10, 50]).cpuMs },
    );
    expect(superlinear).toMatchObject({ growth: 5, roundsTimed: CLEARLY_SUPERLINEAR_ROUNDS });
  });

  it('retries every round while over the allowance but not clearly over', () => {
    const growthThreeEveryRound = [
      25,
      ...Array.from({ length: SCALING_ROUNDS }, () => [10, 30]).flat(),
    ];
    const timing = timeLinearScaling(
      { run: () => undefined, inputLength: 1 },
      { run: () => undefined, inputLength: 8 },
      { cpuMs: scriptedCpuClock(growthThreeEveryRound).cpuMs },
    );
    expect(timing).toMatchObject({ growth: 3, roundsTimed: SCALING_ROUNDS });
  });

  it('rejects sizes that are empty, equal or reversed as a programmer error', () => {
    const probeOf = (inputLength: number): ScalingProbe => ({ run: () => undefined, inputLength });
    expect(() => timeLinearScaling(probeOf(0), probeOf(8))).toThrow(RangeError);
    expect(() => timeLinearScaling(probeOf(8), probeOf(8))).toThrow(RangeError);
    expect(() => timeLinearScaling(probeOf(8), probeOf(1))).toThrow(RangeError);
  });
});

describe('assertLinearScaling', () => {
  it('passes linear work', () => {
    const [small, large] = probesOf(sumOf, LINEAR_LARGE_LENGTH);
    expect(() => assertLinearScaling(small, large)).not.toThrow();
  });

  it('fails quadratic work, naming the sizes and the growth', () => {
    const [small, large] = probesOf(pairwiseEqualCount, QUADRATIC_LARGE_LENGTH);
    expect(() => assertLinearScaling(small, large)).toThrow(LinearBoundExceededError);
    expect(() => assertLinearScaling(small, large)).toThrow(
      /grew superlinearly from 512 to 4096 code units: .* over the allowance of 2/,
    );
  });
});
