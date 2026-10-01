import { describe, expect, it } from 'vitest';
import {
  detectRollCallOrder,
  MAX_PAGES_PER_LIST,
  nextPageOffset,
  planNewestFirstOffsets,
} from './pagination.js';

describe('nextPageOffset', () => {
  it('stops on an empty or short page', () => {
    expect(nextPageOffset({ offset: 0, limit: 250, itemsOnPage: 0, totalCount: 900 })).toBeNull();
    expect(nextPageOffset({ offset: 0, limit: 250, itemsOnPage: 12, totalCount: 900 })).toBeNull();
  });

  it('stops once the count is reached', () => {
    expect(nextPageOffset({ offset: 0, limit: 2, itemsOnPage: 2, totalCount: 2 })).toBeNull();
    expect(nextPageOffset({ offset: 2, limit: 2, itemsOnPage: 2, totalCount: 4 })).toBeNull();
  });

  it('continues while more remain, also when the count grows under us', () => {
    expect(nextPageOffset({ offset: 0, limit: 2, itemsOnPage: 2, totalCount: 5 })).toBe(2);
    expect(nextPageOffset({ offset: 4, limit: 2, itemsOnPage: 2, totalCount: 7 })).toBe(6);
  });

  it('pins the page cap', () => {
    expect(MAX_PAGES_PER_LIST).toBe(200);
  });
});

describe('detectRollCallOrder', () => {
  it.each([
    [[], 'descending'],
    [[7], 'descending'],
    [[9, 8, 3], 'descending'],
    [[1, 2, 3], 'ascending'],
    [[74, 72, 71, 77, 73], 'unordered'],
    [[5, 5], 'unordered'],
  ])('%j → %s', (rolls, order) => {
    expect(detectRollCallOrder(rolls)).toBe(order);
  });
});

describe('planNewestFirstOffsets', () => {
  it.each([
    [1, 'descending', [0]],
    [250, 'descending', [0]],
    [251, 'descending', [0, 250]],
    [700, 'descending', [0, 250, 500]],
    [1, 'ascending', [0]],
    [250, 'ascending', [0]],
    [251, 'ascending', [250, 0]],
    [700, 'ascending', [500, 250, 0]],
    [314, 'unordered', [0, 250]],
    [0, 'unordered', [0]],
  ] as const)('%i items, %s → %j', (totalCount, order, offsets) => {
    expect(planNewestFirstOffsets({ order, totalCount, limit: 250 })).toEqual(offsets);
  });

  it('caps the plan at MAX_PAGES_PER_LIST', () => {
    expect(
      planNewestFirstOffsets({ order: 'descending', totalCount: 10_000, limit: 2 }),
    ).toHaveLength(MAX_PAGES_PER_LIST);
  });
});
