import { describe, expect, it } from 'vitest';
import { TRUNCATION_MARK, truncateAtWord } from './truncate-at-word.js';

describe('truncateAtWord', () => {
  it('returns text at or below the limit unchanged', () => {
    expect(truncateAtWord('short text', 240)).toBe('short text');
    expect(truncateAtWord('exactly ten', 11)).toBe('exactly ten');
  });

  it('cuts at the last space before the limit and counts the ellipsis', () => {
    const result = truncateAtWord('one two three four', 12);
    expect(result).toBe(`one two${TRUNCATION_MARK}`);
    expect(result.length).toBeLessThanOrEqual(12);
  });

  it('keeps a word that ends exactly where the ellipsis begins', () => {
    // room = 7: 'one two' fits, and the next character is a space.
    expect(truncateAtWord('one two three', 8)).toBe(`one two${TRUNCATION_MARK}`);
  });

  it('cuts mid-word when no space falls before the limit', () => {
    expect(truncateAtWord('Supercalifragilistic', 8)).toBe(`Superca${TRUNCATION_MARK}`);
  });

  it('drops spaces before the ellipsis', () => {
    expect(truncateAtWord('alpha    beta gamma', 10)).toBe(`alpha${TRUNCATION_MARK}`);
  });

  it('never exceeds the limit on long nomination lists', () => {
    const long = 'PN12-3 Jane Doe, of Indiana, to be a Member of the Board; '.repeat(200);
    const result = truncateAtWord(long, 240);
    expect(result.length).toBeLessThanOrEqual(240);
    expect(result.endsWith(TRUNCATION_MARK)).toBe(true);
  });

  it('rejects a limit too small to hold a character and the ellipsis', () => {
    expect(() => truncateAtWord('text', 1)).toThrow(RangeError);
    expect(() => truncateAtWord('text', 2.5)).toThrow(RangeError);
  });
});
