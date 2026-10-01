/**
 * Local pagination: we never follow `pagination.next` (it carries an unencoded space and is not
 * the URL our builders produce). Pure.
 */

/** 50,000 items at 250 per page: a hard stop if a count keeps growing under us. */
export const MAX_PAGES_PER_LIST = 200;

/**
 * The next offset, or null: stop on an empty or short page, or once `offset + limit` reaches
 * `totalCount`.
 */
export function nextPageOffset(input: {
  readonly offset: number;
  readonly limit: number;
  readonly itemsOnPage: number;
  readonly totalCount: number;
}): number | null {
  const { offset, limit, itemsOnPage, totalCount } = input;
  if (itemsOnPage === 0 || itemsOnPage < limit) {
    return null;
  }
  const next = offset + limit;
  return next >= totalCount ? null : next;
}

/**
 * How a `house-vote` list page is ordered by roll-call number. The API documents no order, and the
 * recorded 119th-Congress pages (2026-09-27) are `unordered`: neither ascending nor descending.
 */
export const ROLL_CALL_ORDERS = ['descending', 'ascending', 'unordered'] as const;
/** One of {@link ROLL_CALL_ORDERS}. */
export type RollCallOrder = (typeof ROLL_CALL_ORDERS)[number];

/**
 * From the first page's roll numbers: at most one item or strictly decreasing → `descending`;
 * strictly increasing → `ascending`; anything else → `unordered` (the whole list must then be read
 * before walking it newest-first).
 */
export function detectRollCallOrder(rollCallNumbers: readonly number[]): RollCallOrder {
  if (rollCallNumbers.length <= 1) {
    return 'descending';
  }
  const pairs = rollCallNumbers.slice(1).map((current, index) => ({
    previous: rollCallNumbers[index] ?? current,
    current,
  }));
  if (pairs.every(({ previous, current }) => previous > current)) {
    return 'descending';
  }
  if (pairs.every(({ previous, current }) => previous < current)) {
    return 'ascending';
  }
  return 'unordered';
}

/**
 * Page offsets in newest-first order. `descending`: 0, L, 2L, …; `ascending`: the last page
 * (floor((total − 1) / L)·L) down to 0; `unordered`: 0, L, 2L, … (every page is read before the
 * walk, so their order does not matter). Page 0 is part of the plan; callers reuse the page they
 * already fetched rather than requesting it again.
 */
export function planNewestFirstOffsets(input: {
  readonly order: RollCallOrder;
  readonly totalCount: number;
  readonly limit: number;
}): readonly number[] {
  const { order, totalCount, limit } = input;
  if (!Number.isSafeInteger(limit) || limit < 1) {
    throw new RangeError(`limit must be a positive integer, got ${limit}`);
  }
  if (totalCount <= 0) {
    return [0];
  }
  const pageCount = Math.min(Math.ceil(totalCount / limit), MAX_PAGES_PER_LIST);
  const ascendingOffsets = Array.from({ length: pageCount }, (_, index) => index * limit);
  return order === 'ascending' ? ascendingOffsets.toReversed() : ascendingOffsets;
}
