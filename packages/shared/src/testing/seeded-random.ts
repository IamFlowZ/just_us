/**
 * A deterministic source of choices for tests, which never use `Math.random`: a seeded linear
 * congruential generator (LCG). Lifted from `text-normalisation.test.ts` (M1-11), whose arithmetic
 * was inexact: it multiplied two numbers whose product reached about 2^61, so the double dropped the
 * low bits, every state became a multiple of 512, and `state % 24` only ever produced 7 distinct
 * values. Here the arithmetic is exact 32-bit (`Math.imul`), and draws come from the high bits.
 */

/** Numerical Recipes' 32-bit LCG multiplier: exact in `Math.imul`, full period 2^32 with the increment. */
export const LCG_MULTIPLIER = 1_664_525;
/** Numerical Recipes' 32-bit LCG increment. */
export const LCG_INCREMENT = 1_013_904_223;
const UINT32_RANGE = 2 ** 32;

/** Pure: the state after `state` (any number; read as its low 32 bits). */
export function nextLcgState(state: number): number {
  return (Math.imul(state, LCG_MULTIPLIER) + LCG_INCREMENT) >>> 0;
}

/**
 * A deterministic source of choices for tests. Draws use the high bits (`state / 2^32 × bound`),
 * which an LCG randomises well; its low bits cycle with short periods.
 */
export interface SeededRandom {
  /** A whole number in [0, exclusiveBound). Throws RangeError unless exclusiveBound is a positive integer. */
  readonly integerBelow: (exclusiveBound: number) => number;
  /** One element of a non-empty list. Throws RangeError on an empty list. */
  readonly pick: <Choice>(choices: readonly Choice[]) => Choice;
  /** True with probability `numerator / denominator`. Throws RangeError unless 0 ≤ numerator ≤ denominator, both integers, denominator positive. */
  readonly chance: (numerator: number, denominator: number) => boolean;
}

/**
 * A {@link SeededRandom} starting from `seed` (any number; read as its low 32 bits). The state is
 * a closure variable that never escapes, the same contained mutability as `withDistinctKeys` in
 * `redaction.ts`: the same seed always gives the same sequence of draws.
 */
export function createSeededRandom(seed: number): SeededRandom {
  let state = seed >>> 0;
  const integerBelow = (exclusiveBound: number): number => {
    if (!Number.isSafeInteger(exclusiveBound) || exclusiveBound <= 0) {
      throw new RangeError(`integerBelow needs a positive whole bound, got ${exclusiveBound}`);
    }
    state = nextLcgState(state);
    return Math.floor((state / UINT32_RANGE) * exclusiveBound);
  };
  const pick = <Choice>(choices: readonly Choice[]): Choice => {
    if (choices.length === 0) {
      throw new RangeError('pick needs at least one choice');
    }
    // The index is always in range, so the element exists; the cast only drops the `undefined`
    // that indexed access adds (a list whose own elements may be undefined keeps them).
    return choices[integerBelow(choices.length)] as Choice;
  };
  const chance = (numerator: number, denominator: number): boolean => {
    if (
      !Number.isSafeInteger(numerator) ||
      !Number.isSafeInteger(denominator) ||
      denominator <= 0 ||
      numerator < 0 ||
      numerator > denominator
    ) {
      throw new RangeError(
        `chance needs 0 ≤ numerator ≤ denominator, got ${numerator}/${denominator}`,
      );
    }
    return integerBelow(denominator) < numerator;
  };
  return { integerBelow, pick, chance };
}
