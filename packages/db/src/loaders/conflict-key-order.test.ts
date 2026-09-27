import { describe, expect, it } from 'vitest';
import { sortByConflictKey } from './conflict-key-order.js';

/** Every ordering of `items`, so a test can prove the result does not depend on input order. */
function permutationsOf<T>(items: ReadonlyArray<T>): ReadonlyArray<ReadonlyArray<T>> {
  if (items.length <= 1) {
    return [items];
  }
  return items.flatMap((item, index) =>
    permutationsOf([...items.slice(0, index), ...items.slice(index + 1)]).map((rest) => [
      item,
      ...rest,
    ]),
  );
}

describe('sortByConflictKey', () => {
  const byOwnValue = (value: unknown) => [value];

  it('produces the same order whatever order the items arrive in', () => {
    const rows = [
      { source: 'openstates', sourceId: 'ocd-person/1' },
      { source: 'congress_gov', sourceId: 'B001' },
      { source: 'congress_gov', sourceId: 'A002' },
      { source: 'senate_gov', sourceId: 'S391' },
    ];
    const orders = permutationsOf(rows).map((permutation) =>
      sortByConflictKey(permutation, (row) => [row.source, row.sourceId]),
    );

    expect(orders).toHaveLength(24);
    for (const order of orders) {
      expect(order).toEqual([
        { source: 'congress_gov', sourceId: 'A002' },
        { source: 'congress_gov', sourceId: 'B001' },
        { source: 'openstates', sourceId: 'ocd-person/1' },
        { source: 'senate_gov', sourceId: 'S391' },
      ]);
    }
  });

  it('compares column by column: the first column decides before the second is looked at', () => {
    const sorted = sortByConflictKey(
      [
        ['b', 'a'],
        ['a', 'z'],
        ['a', 'b'],
      ],
      (key) => key,
    );

    expect(sorted).toEqual([
      ['a', 'b'],
      ['a', 'z'],
      ['b', 'a'],
    ]);
  });

  it('keeps columns apart, unlike sorting on the joined text', () => {
    // Joined as "a0:x" and "a:y", the first would sort first (0 < :); as columns, "a" < "a0".
    const sorted = sortByConflictKey(
      [
        ['a0', 'x'],
        ['a', 'y'],
      ],
      (key) => key,
    );

    expect(sorted).toEqual([
      ['a', 'y'],
      ['a0', 'x'],
    ]);
  });

  it('orders strings by UTF-16 code unit, not by locale', () => {
    // localeCompare would give a, ä, b, B, Z (or similar, depending on ICU data and locale).
    const sorted = sortByConflictKey(['b', 'ä', 'Z', 'a', 'B'], byOwnValue);

    expect(sorted).toEqual(['B', 'Z', 'a', 'b', 'ä']);
  });

  it('sorts a key that is a prefix of another first', () => {
    expect(sortByConflictKey(['S0010', 'S001', 'S00'], byOwnValue)).toEqual([
      'S00',
      'S001',
      'S0010',
    ]);
  });

  it('puts nulls first, apart from any string, including "null"', () => {
    const sorted = sortByConflictKey(
      [
        ['federal', 'null'],
        ['federal', 'A'],
        ['federal', null],
      ],
      (key) => key,
    );

    expect(sorted).toEqual([
      ['federal', null],
      ['federal', 'A'],
      ['federal', 'null'],
    ]);
  });

  it('orders numbers by their decimal text: deterministic, not numeric', () => {
    expect(sortByConflictKey([9, 10, 1, 100], byOwnValue)).toEqual([1, 10, 100, 9]);
  });

  it('orders dates by their ISO text, which is chronological', () => {
    const later = new Date('2026-11-04T00:00:00.000Z');
    const earlier = new Date('2026-01-05T00:00:00.000Z');

    expect(sortByConflictKey([later, earlier], byOwnValue)).toEqual([earlier, later]);
  });

  it('orders mixed-type composite keys, e.g. districts (level, chamber, state, number, cycle)', () => {
    const statewide = ['federal', 'senate', 'IN', null, '2022'];
    const district7 = ['federal', 'house', 'IN', 7, '2022'];
    const district10 = ['federal', 'house', 'IN', 10, '2022'];

    const sorted = sortByConflictKey([statewide, district7, district10], (key) => key);

    expect(sorted).toEqual([district10, district7, statewide]);
  });

  it('returns a new array and leaves the input as it was', () => {
    const input = ['c', 'a', 'b'];
    const sorted = sortByConflictKey(input, byOwnValue);

    expect(sorted).toEqual(['a', 'b', 'c']);
    expect(sorted).not.toBe(input);
    expect(input).toEqual(['c', 'a', 'b']);
  });

  it('returns an empty array for no items', () => {
    expect(sortByConflictKey([], byOwnValue)).toEqual([]);
  });
});
