/**
 * The order loaders write rows in. A multi-row `insert ... on conflict do update` locks each
 * conflicting row when it reaches it, in the statement's row order, and keeps the lock until the
 * transaction ends. Two concurrent statements that reach the same rows in opposite orders can each
 * hold a row the other is waiting for, and Postgres aborts one of them with a deadlock (SQLSTATE
 * 40P01). Sorting every batch by its conflict key gives all writers one lock order, so the later
 * writer queues behind the earlier one instead.
 */

/**
 * A row's conflict key: the values of its conflict-target columns in conflict-target order, e.g.
 * `[source, sourceId]`.
 */
export type ConflictKey = ReadonlyArray<unknown>;

/** A conflict key reduced to comparable text, one entry per column; `undefined` is SQL null. */
type ConflictSortKey = ReadonlyArray<string | undefined>;

/** Orders two strings by UTF-16 code unit: independent of locale and ICU data, unlike `localeCompare`. */
function compareCodeUnits(left: string, right: string): number {
  if (left < right) {
    return -1;
  }
  if (left > right) {
    return 1;
  }
  return 0;
}

/**
 * The text one column value sorts by. Strings sort as themselves, so a text key orders the same in
 * every loader; other values by a canonical rendering (`String` for numbers, bigints, and booleans,
 * JSON for dates and other objects). The order only has to be the same in every process, not
 * meaningful: `10` sorts before `9`.
 */
function toSortText(value: unknown): string | undefined {
  if (value === null || value === undefined) {
    return undefined;
  }
  if (typeof value === 'string') {
    return value;
  }
  if (typeof value === 'object') {
    return JSON.stringify(value);
  }
  return String(value);
}

/** Nulls first (a `nulls not distinct` key can conflict on them), then by code unit. */
function compareSortTexts(left: string | undefined, right: string | undefined): number {
  if (left === undefined || right === undefined) {
    if (left === right) {
      return 0;
    }
    return left === undefined ? -1 : 1;
  }
  return compareCodeUnits(left, right);
}

/** Column by column; a key that is a prefix of the other sorts first. */
function compareSortKeys(left: ConflictSortKey, right: ConflictSortKey): number {
  const sharedLength = Math.min(left.length, right.length);
  for (let index = 0; index < sharedLength; index += 1) {
    const order = compareSortTexts(left[index], right[index]);
    if (order !== 0) {
      return order;
    }
  }
  return left.length - right.length;
}

/**
 * Returns a copy of `items` sorted by conflict key; `items` itself is left as it is.
 *
 * Loaders write every batch in this order because lock order must match across concurrent writers:
 * whatever order callers pass rows in, two batches that share keys lock the shared rows in the same
 * sequence, so the later batch waits for the earlier one instead of deadlocking with it. Keys are
 * compared column by column: nulls first, strings by UTF-16 code unit (never by locale, which could
 * differ between processes), other values by their canonical text. Loaders reject repeated keys
 * before sorting, so no two items compare equal.
 */
export function sortByConflictKey<TItem>(
  items: ReadonlyArray<TItem>,
  conflictKeyOf: (item: TItem) => ConflictKey,
): ReadonlyArray<TItem> {
  return items
    .map((item) => ({ item, sortKey: conflictKeyOf(item).map(toSortText) }))
    .toSorted((left, right) => compareSortKeys(left.sortKey, right.sortKey))
    .map(({ item }) => item);
}
