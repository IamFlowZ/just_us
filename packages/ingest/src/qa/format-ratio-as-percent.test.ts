import { describe, expect, it } from 'vitest';
import { formatRatioAsPercent, PERCENT_ROUNDINGS } from './format-ratio-as-percent.js';

describe('formatRatioAsPercent', () => {
  it('prints an exact thousandth the same either way', () => {
    for (const rounding of PERCENT_ROUNDINGS) {
      expect(formatRatioAsPercent(501, 100_000, rounding)).toBe('0.501%');
      expect(formatRatioAsPercent(50, 10_000, rounding)).toBe('0.500%');
      expect(formatRatioAsPercent(1, 1, rounding)).toBe('100.000%');
      expect(formatRatioAsPercent(0, 7, rounding)).toBe('0.000%');
    }
  });

  it("'up' takes the ceiling: a rate just above a thousandth never prints as it", () => {
    expect(formatRatioAsPercent(5_004, 1_000_000, 'up')).toBe('0.501%');
    expect(formatRatioAsPercent(50_001, 10_000_000, 'up')).toBe('0.501%');
    expect(formatRatioAsPercent(269, 53_732, 'up')).toBe('0.501%');
    expect(formatRatioAsPercent(1, 100_000_000, 'up')).toBe('0.001%');
  });

  it("'nearest' rounds half up", () => {
    expect(formatRatioAsPercent(5_004, 1_000_000, 'nearest')).toBe('0.500%');
    expect(formatRatioAsPercent(5_005, 1_000_000, 'nearest')).toBe('0.501%');
    expect(formatRatioAsPercent(269, 53_732, 'nearest')).toBe('0.501%');
    expect(formatRatioAsPercent(2, 3, 'nearest')).toBe('66.667%');
    expect(formatRatioAsPercent(1, 3, 'nearest')).toBe('33.333%');
  });

  it('a zero denominator prints 0.000%', () => {
    expect(formatRatioAsPercent(0, 0, 'up')).toBe('0.000%');
    expect(formatRatioAsPercent(0, 0, 'nearest')).toBe('0.000%');
  });

  it('rejects negative, fractional and unsafe counts', () => {
    expect(() => formatRatioAsPercent(-1, 10, 'up')).toThrow(RangeError);
    expect(() => formatRatioAsPercent(1, -10, 'up')).toThrow(RangeError);
    expect(() => formatRatioAsPercent(0.5, 10, 'nearest')).toThrow(RangeError);
    expect(() => formatRatioAsPercent(1, 2.5, 'nearest')).toThrow(RangeError);
    expect(() => formatRatioAsPercent(Number.NaN, 10, 'up')).toThrow(RangeError);
    expect(() => formatRatioAsPercent(2 ** 53, 10, 'up')).toThrow(RangeError);
  });
});
