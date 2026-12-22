import { describe, expect, it } from 'vitest';
import { LinearBoundExceededError } from './calibrated-linear-time.js';
import {
  assertLinearScaling,
  LINEAR_SCALING_GROWTH_ALLOWANCE,
  SCALING_MAXIMUM_LARGE_REPETITIONS,
  type ScalingProbe,
  timeLinearScaling,
} from './linear-scaling.js';

/**
 * The growth-rate timing on work of known shape: a linear pass and a quadratic pair loop over
 * arrays of numbers. Both sizes run in milliseconds, so this file stays fast; the sizes differ by
 * eight times, the ratio the log-line assertion uses.
 */

const SIZE_RATIO = 8;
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

  it('repeats a run too fast to time, up to the cap', () => {
    const instant: ScalingProbe = { run: () => undefined, inputLength: 1 };
    const timing = timeLinearScaling(instant, { run: () => undefined, inputLength: 2 });
    expect(timing.largeRepetitions).toBe(SCALING_MAXIMUM_LARGE_REPETITIONS);
    expect(timing.smallRepetitions).toBe(2 * SCALING_MAXIMUM_LARGE_REPETITIONS);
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
