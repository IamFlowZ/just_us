import { describe, expect, it } from 'vitest';
import { deepFreeze } from './deep-freeze.js';
import { assertChildrenBelongToRoots, groupRowsBy } from './group-rows.js';
import { toIsoInstant, toNullableIsoInstant } from './view-primitives.js';

describe('groupRowsBy', () => {
  it('groups by key keeping input order within and across groups', () => {
    const rows = [
      { parent: 'b', n: 1 },
      { parent: 'a', n: 2 },
      { parent: 'b', n: 3 },
    ];
    const groups = groupRowsBy(rows, (row) => row.parent);
    expect([...groups.keys()]).toEqual(['b', 'a']);
    expect(groups.get('b')?.map((row) => row.n)).toEqual([1, 3]);
    expect(groupRowsBy([], (row: { parent: string }) => row.parent).size).toBe(0);
  });
});

describe('assertChildrenBelongToRoots', () => {
  it('passes when every parent is a root and throws an impossible-state Error otherwise', () => {
    const groups = groupRowsBy([{ parent: 'a' }], (row) => row.parent);
    expect(() => assertChildrenBelongToRoots(groups, new Set(['a', 'b']), 'term')).not.toThrow();
    expect(() => assertChildrenBelongToRoots(groups, new Set(['b']), 'term')).toThrow(
      /impossible: term row for parent a/,
    );
  });
});

describe('deepFreeze', () => {
  it('freezes nested objects and arrays and returns the same value', () => {
    const value = { list: [{ name: 'x' }], nested: { deeper: { n: 1 } } };
    expect(deepFreeze(value)).toBe(value);
    expect(Object.isFrozen(value.list)).toBe(true);
    expect(Object.isFrozen(value.list[0])).toBe(true);
    expect(Object.isFrozen(value.nested.deeper)).toBe(true);
    expect(deepFreeze(null)).toBeNull();
  });
});

describe('toIsoInstant', () => {
  it('writes the UTC ISO instant and passes null through', () => {
    expect(toIsoInstant(new Date('2026-03-25T19:22:00Z'))).toBe('2026-03-25T19:22:00.000Z');
    expect(toNullableIsoInstant(null)).toBeNull();
    expect(() => toIsoInstant(new Date('invalid'))).toThrow(RangeError);
  });
});
