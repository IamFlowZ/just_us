/**
 * Acceptance tests for local pagination (AC4, AC5), independent of the implementer's own tests.
 * Derived from the design's pagination contract and the M1-04 implementation log's deviation from
 * it: the real, recorded house-vote list is `unordered` (neither strictly ascending nor strictly
 * descending), so `detectRollCallOrder` must classify it as a third state rather than throwing, and
 * `planNewestFirstOffsets` must still visit every page for it.
 */
import { describe, expect, it } from 'vitest';
import { readJsonFixture } from '../testing/federal-fixtures.js';
import { houseVotesUrl } from './congress-gov-urls.js';
import {
  detectRollCallOrder,
  MAX_PAGES_PER_LIST,
  nextPageOffset,
  planNewestFirstOffsets,
  type RollCallOrder,
} from './pagination.js';
import { houseVoteListPageSchema } from './schemas/house-votes.js';

describe('detectRollCallOrder', () => {
  it('classifies zero or one item as descending: nothing to compare', () => {
    expect(detectRollCallOrder([])).toBe('descending');
    expect(detectRollCallOrder([42])).toBe('descending');
  });

  it('classifies a strictly decreasing sequence as descending', () => {
    expect(detectRollCallOrder([306, 240, 100, 1])).toBe('descending');
  });

  it('classifies a strictly increasing sequence as ascending', () => {
    expect(detectRollCallOrder([1, 100, 240, 306])).toBe('ascending');
  });

  it('classifies a shuffled sequence as unordered rather than throwing', () => {
    expect(detectRollCallOrder([306, 1, 240, 100])).toBe('unordered');
  });

  it('treats two equal neighbours as unordered: it is neither strictly ascending nor descending', () => {
    expect(detectRollCallOrder([100, 100, 50])).toBe('unordered');
    expect(detectRollCallOrder([50, 100, 100])).toBe('unordered');
  });

  it('matches the real, recorded 119th-Congress 2nd-session list, which is unordered (2026-09-27)', async () => {
    const page = await readJsonFixture(
      houseVotesUrl(119, 2, { offset: 0, limit: 250 }),
      houseVoteListPageSchema,
    );
    const rollNumbers = page.value.houseRollCallVotes.map((item) => item.rollCallNumber);
    expect(rollNumbers.length).toBeGreaterThan(1);
    expect(detectRollCallOrder(rollNumbers)).toBe('unordered');
  });
});

describe('planNewestFirstOffsets', () => {
  const ORDERS: readonly RollCallOrder[] = ['descending', 'ascending', 'unordered'];

  it('returns a single offset 0 for a zero or negative total, whatever the order', () => {
    for (const order of ORDERS) {
      expect(planNewestFirstOffsets({ order, totalCount: 0, limit: 250 })).toEqual([0]);
      expect(planNewestFirstOffsets({ order, totalCount: -5, limit: 250 })).toEqual([0]);
    }
  });

  it('descending: ascending page order, since the newest page is already page 0', () => {
    expect(planNewestFirstOffsets({ order: 'descending', totalCount: 700, limit: 250 })).toEqual([
      0, 250, 500,
    ]);
  });

  it('ascending: reversed, so the newest page (the last one) is read first', () => {
    expect(planNewestFirstOffsets({ order: 'ascending', totalCount: 700, limit: 250 })).toEqual([
      500, 250, 0,
    ]);
  });

  it('unordered: the same offsets as descending — every page must be read at least once', () => {
    const unordered = planNewestFirstOffsets({ order: 'unordered', totalCount: 700, limit: 250 });
    const descending = planNewestFirstOffsets({ order: 'descending', totalCount: 700, limit: 250 });
    expect(unordered).toEqual([0, 250, 500]);
    expect(unordered).toEqual(descending);
  });

  it('caps the page count at MAX_PAGES_PER_LIST even for a huge total', () => {
    const offsets = planNewestFirstOffsets({
      order: 'descending',
      totalCount: 10_000_000,
      limit: 250,
    });
    expect(offsets).toHaveLength(MAX_PAGES_PER_LIST);
    expect(offsets[0]).toBe(0);
  });

  it('rejects a non-positive limit', () => {
    expect(() => planNewestFirstOffsets({ order: 'descending', totalCount: 10, limit: 0 })).toThrow(
      RangeError,
    );
    expect(() => planNewestFirstOffsets({ order: 'ascending', totalCount: 10, limit: -1 })).toThrow(
      RangeError,
    );
  });
});

describe('nextPageOffset', () => {
  it('stops on an empty page', () => {
    expect(nextPageOffset({ offset: 0, limit: 250, itemsOnPage: 0, totalCount: 10 })).toBeNull();
  });

  it('stops on a short (trimmed) page even when the count says there is more', () => {
    expect(nextPageOffset({ offset: 0, limit: 250, itemsOnPage: 12, totalCount: 5000 })).toBeNull();
  });

  it('continues while a full page has not yet reached the total', () => {
    expect(nextPageOffset({ offset: 0, limit: 250, itemsOnPage: 250, totalCount: 500 })).toBe(250);
  });

  it('stops exactly when offset + limit reaches the total, even on a full page', () => {
    expect(
      nextPageOffset({ offset: 250, limit: 250, itemsOnPage: 250, totalCount: 500 }),
    ).toBeNull();
  });

  it('stops rather than looping forever when the count has shrunk below what was already read', () => {
    expect(
      nextPageOffset({ offset: 250, limit: 250, itemsOnPage: 250, totalCount: 100 }),
    ).toBeNull();
  });
});
