/** M1-13 AC5d, tester: rounding boundaries derived from the card's own example (0.5004% must not print 0.500%). */
import { describe, expect, it } from 'vitest';
import { formatRatioAsPercent } from './format-ratio-as-percent.js';

describe('formatRatioAsPercent (adversarial)', () => {
  it.each([
    [5_004, 1_000_000, 'up', '0.501%'],
    [5_004, 1_000_000, 'nearest', '0.500%'],
    [5_000, 1_000_000, 'up', '0.500%'],
    [1, 3, 'up', '33.334%'],
    [1, 3, 'nearest', '33.333%'],
    [2, 3, 'nearest', '66.667%'],
    [1, 1, 'up', '100.000%'],
    [0, 7, 'up', '0.000%'],
    [5, 0, 'up', '0.000%'],
    [1, 100_000_000, 'up', '0.001%'],
    [9_007_199_254_740_990, 9_007_199_254_740_991, 'up', '100.000%'],
  ] as const)('%i / %i (%s) -> %s', (numerator, denominator, rounding, expected) => {
    expect(formatRatioAsPercent(numerator, denominator, rounding)).toBe(expected);
  });

  it.each([
    [-1, 5],
    [1.5, 5],
    [1, -5],
    [Number.NaN, 5],
    [1, Number.POSITIVE_INFINITY],
  ])('rejects %s / %s', (numerator, denominator) => {
    expect(() => formatRatioAsPercent(numerator, denominator, 'up')).toThrow(RangeError);
  });
});
