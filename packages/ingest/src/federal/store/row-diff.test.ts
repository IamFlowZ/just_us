import { describe, expect, it } from 'vitest';
import { isStoredChildSetEqual, isStoredRowEqual } from './row-diff.js';

describe('isStoredRowEqual', () => {
  it('compares only the incoming keys by default', () => {
    expect(isStoredRowEqual({ a: 1, b: 2 }, { a: 1 })).toBe(true);
    expect(isStoredRowEqual({ a: 1 }, { a: 2 })).toBe(false);
  });
  it('compares Dates by instant and treats undefined as null', () => {
    expect(
      isStoredRowEqual(
        { at: new Date('2026-01-01T00:00:00Z') },
        { at: new Date(Date.parse('2026-01-01T00:00:00Z')) },
      ),
    ).toBe(true);
    expect(isStoredRowEqual({ at: new Date(1) }, { at: '1970-01-01T00:00:00.001Z' })).toBe(false);
    expect(isStoredRowEqual({ a: null }, { a: undefined })).toBe(true);
    expect(isStoredRowEqual({}, { a: null })).toBe(true);
  });
  it('compares json deeply, ignoring key order', () => {
    expect(
      isStoredRowEqual(
        { raw: { b: [1, { c: 2 }], a: 'x' } },
        { raw: { a: 'x', b: [1, { c: 2 }] } },
      ),
    ).toBe(true);
    expect(isStoredRowEqual({ raw: { a: [1, 2] } }, { raw: { a: [2, 1] } })).toBe(false);
  });
  it('can restrict the compared keys', () => {
    expect(isStoredRowEqual({ a: 1, b: 2 }, { a: 1, b: 3 }, ['a'])).toBe(true);
  });
});

describe('isStoredChildSetEqual', () => {
  it('matches rows by key regardless of order', () => {
    expect(
      isStoredChildSetEqual(
        [
          { key: 'x', v: 1 },
          { key: 'y', v: 2 },
        ],
        [
          { key: 'y', v: 2 },
          { key: 'x', v: 1 },
        ],
        'key',
      ),
    ).toBe(true);
  });
  it('detects additions, removals and changes', () => {
    expect(isStoredChildSetEqual([{ key: 'x', v: 1 }], [], 'key')).toBe(false);
    expect(isStoredChildSetEqual([{ key: 'x', v: 1 }], [{ key: 'z', v: 1 }], 'key')).toBe(false);
    expect(isStoredChildSetEqual([{ key: 'x', v: 1 }], [{ key: 'x', v: 2 }], 'key')).toBe(false);
  });
});
