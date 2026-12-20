import { describe, expect, it } from 'vitest';
import { ELLIPSIS, truncateAtWordBoundary } from './truncate-at-word-boundary.js';

describe('truncateAtWordBoundary', () => {
  it('returns text that fits unchanged, including text exactly at the limit', () => {
    expect(truncateAtWordBoundary('Election of the Speaker', 30)).toBe('Election of the Speaker');
    expect(truncateAtWordBoundary('abcde', 5)).toBe('abcde');
  });

  it('cuts at the last space that leaves room for the ellipsis, which counts', () => {
    const shortened = truncateAtWordBoundary('On Motion to Recommit: H.R. 5103', 20);
    expect(shortened).toBe(`On Motion to${ELLIPSIS}`);
    expect(shortened.length).toBeLessThanOrEqual(20);
  });

  it('keeps a word that ends exactly where the ellipsis starts', () => {
    // 'On Motion to' is 12 characters: with the ellipsis, 13.
    expect(truncateAtWordBoundary('On Motion to Recommit', 13)).toBe(`On Motion to${ELLIPSIS}`);
  });

  it('drops separators that would dangle before the ellipsis', () => {
    expect(truncateAtWordBoundary('On Motion to Recommit: H.R. 5103', 24)).toBe(
      `On Motion to Recommit${ELLIPSIS}`,
    );
    expect(truncateAtWordBoundary('SB 14 - Rogers - 3rd Reading', 17)).toBe(
      `SB 14 - Rogers${ELLIPSIS}`,
    );
  });

  it('cuts mid-word when the first word alone is over the budget', () => {
    expect(truncateAtWordBoundary('Supercalifragilistic word', 8)).toBe(`Superca${ELLIPSIS}`);
  });

  it('throws on a budget that cannot hold a character and the ellipsis', () => {
    expect(() => truncateAtWordBoundary('anything', 1)).toThrow(RangeError);
    expect(() => truncateAtWordBoundary('anything', 2.5)).toThrow(RangeError);
  });
});
