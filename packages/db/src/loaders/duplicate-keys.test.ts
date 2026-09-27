import { describe, expect, it } from 'vitest';
import { DuplicateKeyInBatchError } from '../errors.js';
import { assertNoDuplicateKeys, findDuplicateKeys } from './duplicate-keys.js';

describe('findDuplicateKeys', () => {
  it('returns nothing for distinct keys', () => {
    expect(findDuplicateKeys(['a', 'b', 'c'])).toEqual([]);
  });

  it('lists each repeated key once, in first-occurrence order', () => {
    expect(findDuplicateKeys(['b', 'a', 'b', 'c', 'a', 'b'])).toEqual(['b', 'a']);
  });
});

describe('assertNoDuplicateKeys', () => {
  it('names the table and the offending keys', () => {
    expect(() => assertNoDuplicateKeys('bills', ['x', 'y', 'x'])).toThrow(DuplicateKeyInBatchError);
    expect(() => assertNoDuplicateKeys('bills', ['x', 'y', 'x'])).toThrow(/"bills".*\(x\)/);
  });

  it('passes distinct keys through', () => {
    expect(() => assertNoDuplicateKeys('bills', ['x', 'y'])).not.toThrow();
  });
});
