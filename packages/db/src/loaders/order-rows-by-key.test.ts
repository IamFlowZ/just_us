import { describe, expect, it } from 'vitest';
import { DB_ERROR_CODES, DbError, UpsertRowMissingError } from '../errors.js';
import { orderRowsByKey } from './order-rows-by-key.js';

describe('orderRowsByKey', () => {
  it('returns one row per input key, in input order', () => {
    const rowsByKey = new Map([
      ['a', { id: '1' }],
      ['b', { id: '2' }],
      ['c', { id: '3' }],
    ]);
    expect(orderRowsByKey('bills', ['c', 'a', 'b'], rowsByKey)).toEqual([
      { id: '3' },
      { id: '1' },
      { id: '2' },
    ]);
  });

  it('throws a DbError with a stable code when a key has no row', () => {
    const attempt = () => orderRowsByKey('bills', ['a', 'b'], new Map([['a', { id: '1' }]]));

    expect(attempt).toThrow(UpsertRowMissingError);
    expect(attempt).toThrow(DbError);
    try {
      attempt();
    } catch (error) {
      expect(error).toMatchObject({
        code: DB_ERROR_CODES.upsertRowMissing,
        tableName: 'bills',
        key: 'b',
      });
      expect((error as Error).message).toContain('"bills"');
    }
  });

  it('escapes control characters of the missing key in the message', () => {
    expect(() => orderRowsByKey('bills', ['x\u0000y'], new Map())).toThrow(/x\\u0000y/);
  });
});
