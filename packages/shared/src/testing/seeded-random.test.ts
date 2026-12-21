import { describe, expect, it } from 'vitest';
import {
  createSeededRandom,
  LCG_INCREMENT,
  LCG_MULTIPLIER,
  nextLcgState,
} from './seeded-random.js';

const SEED = 20_261_221;
const DRAW_COUNT = 1_000;

function draws(seed: number, bound: number, count: number): readonly number[] {
  const random = createSeededRandom(seed);
  return Array.from({ length: count }, () => random.integerBelow(bound));
}

describe('nextLcgState', () => {
  it('is the exact 32-bit LCG step', () => {
    expect(nextLcgState(0)).toBe(LCG_INCREMENT);
    expect(nextLcgState(1)).toBe(LCG_MULTIPLIER + LCG_INCREMENT);
    // (2^32 - 1) × a + c, modulo 2^32, computed exactly with BigInt.
    const expected = Number(
      (BigInt(2 ** 32 - 1) * BigInt(LCG_MULTIPLIER) + BigInt(LCG_INCREMENT)) % 2n ** 32n,
    );
    expect(nextLcgState(2 ** 32 - 1)).toBe(expected);
  });

  it('always returns an unsigned 32-bit integer', () => {
    const states = Array.from({ length: 100 }).reduce<readonly number[]>(
      (sequence) => [...sequence, nextLcgState(sequence.at(-1) ?? SEED)],
      [],
    );
    expect(states.every((state) => Number.isInteger(state) && state >= 0 && state < 2 ** 32)).toBe(
      true,
    );
  });
});

describe('createSeededRandom', () => {
  it('gives the same sequence for the same seed, and a different one for another seed', () => {
    expect(draws(SEED, 1_000_000, 50)).toEqual(draws(SEED, 1_000_000, 50));
    expect(draws(SEED, 1_000_000, 50)).not.toEqual(draws(SEED + 1, 1_000_000, 50));
  });

  it.each([1, 2, 7, 24, 100])('keeps integerBelow(%i) in range', (bound) => {
    const values = draws(SEED, bound, DRAW_COUNT);
    expect(values.every((value) => Number.isInteger(value) && value >= 0 && value < bound)).toBe(
      true,
    );
  });

  it('covers every value of a small bound within 1,000 draws (the old generator gave 7 of 24)', () => {
    expect(new Set(draws(SEED, 24, DRAW_COUNT)).size).toBe(24);
    expect(new Set(draws(20_260_927, 24, DRAW_COUNT)).size).toBe(24);
  });

  it('picks only elements of the list, and every one of a short list', () => {
    const random = createSeededRandom(SEED);
    const choices = ['a', 'b', 'c'] as const;
    const picked = Array.from({ length: 300 }, () => random.pick(choices));
    expect(new Set(picked)).toEqual(new Set(choices));
  });

  it('answers chance(0, n) never and chance(n, n) always, and chance(1, 2) about half the time', () => {
    const random = createSeededRandom(SEED);
    const never = Array.from({ length: 200 }, () => random.chance(0, 5));
    const always = Array.from({ length: 200 }, () => random.chance(5, 5));
    const halves = Array.from({ length: DRAW_COUNT }, () => random.chance(1, 2));
    expect(never.some(Boolean)).toBe(false);
    expect(always.every(Boolean)).toBe(true);
    const trueCount = halves.filter(Boolean).length;
    expect(trueCount).toBeGreaterThan(400);
    expect(trueCount).toBeLessThan(600);
  });

  it.each([0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY])(
    'throws RangeError for integerBelow(%s)',
    (bound) => {
      expect(() => createSeededRandom(SEED).integerBelow(bound)).toThrow(RangeError);
    },
  );

  it('throws RangeError for pick([])', () => {
    expect(() => createSeededRandom(SEED).pick([])).toThrow(RangeError);
  });

  it.each([
    [1, 0],
    [-1, 2],
    [3, 2],
    [0.5, 2],
  ])('throws RangeError for chance(%s, %s)', (numerator, denominator) => {
    expect(() => createSeededRandom(SEED).chance(numerator, denominator)).toThrow(RangeError);
  });
});
