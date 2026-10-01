import { describe, expect, it } from 'vitest';
import { formatOrdinal } from './format-ordinal.js';

describe('formatOrdinal', () => {
  it.each([
    [1, '1st'],
    [2, '2nd'],
    [3, '3rd'],
    [4, '4th'],
    [11, '11th'],
    [12, '12th'],
    [13, '13th'],
    [21, '21st'],
    [101, '101st'],
    [111, '111th'],
    [112, '112th'],
    [119, '119th'],
    [120, '120th'],
    [121, '121st'],
    [122, '122nd'],
    [123, '123rd'],
  ])('%i → %s', (value, expected) => {
    expect(formatOrdinal(value)).toBe(expected);
  });

  it.each([-1, 1.5, Number.NaN])('rejects %s', (value) => {
    expect(() => formatOrdinal(value)).toThrow(RangeError);
  });
});
