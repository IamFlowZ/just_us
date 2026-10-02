import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  ROLL_CALL_VOTE_ARRAY_PATHS,
  rollCallVoteDocumentSchema,
} from '../federal/senate/roll-call-vote-schema.js';
import { rollCallVoteUrl } from '../federal/senate/senate-gov-urls.js';
import { readFixtureXml } from '../federal/senate/testing/fixture-documents.js';
import { canonicalJson, contentSha256, sha256HexOfText } from './content-hash.js';

/** Rebuilds a JSON value with every object's keys in reverse order (what jsonb may hand back). */
function reverseKeys(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(reverseKeys);
  }
  if (typeof value === 'object' && value !== null) {
    return Object.fromEntries(
      Object.entries(value)
        .reverse()
        .map(([key, member]) => [key, reverseKeys(member)]),
    );
  }
  return value;
}

describe('canonicalJson', () => {
  it('sorts object keys recursively and keeps array order', () => {
    expect(canonicalJson({ b: 1, a: { d: [3, 1], c: null } })).toBe(
      '{"a":{"c":null,"d":[3,1]},"b":1}',
    );
    expect(canonicalJson([2, 1])).not.toBe(canonicalJson([1, 2]));
  });

  it('orders keys by UTF-16 code unit, not locale', () => {
    expect(canonicalJson({ b: 0, B: 0, a: 0, _: 0 })).toBe('{"B":0,"_":0,"a":0,"b":0}');
  });

  it('omits undefined properties the way JSON and jsonb do', () => {
    expect(canonicalJson({ a: 1, b: undefined })).toBe('{"a":1}');
  });

  it('rejects values with no JSON form', () => {
    const cyclic: { self?: unknown } = {};
    cyclic.self = cyclic;
    for (const value of [
      undefined,
      () => 1,
      Symbol('x'),
      1n,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      new Date(0),
      new Map(),
      cyclic,
      [undefined],
    ]) {
      expect(() => canonicalJson(value)).toThrow(TypeError);
    }
  });

  it('allows the same object twice when it is not a cycle', () => {
    const shared = { a: 1 };
    expect(canonicalJson([shared, shared])).toBe('[{"a":1},{"a":1}]');
  });
});

describe('contentSha256', () => {
  it('is the sha256 of the canonical JSON', () => {
    expect(contentSha256({ b: 1, a: 2 })).toBe(sha256HexOfText('{"a":2,"b":1}'));
    expect(sha256HexOfText('')).toBe(
      'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
    );
  });

  it('survives a jsonb-shaped round trip of a real detail document', () => {
    const document = readFixtureXml(
      rollCallVoteUrl(119, 2, 244),
      rollCallVoteDocumentSchema,
      ROLL_CALL_VOTE_ARRAY_PATHS,
    );
    const roundTripped = reverseKeys(JSON.parse(JSON.stringify(document)));
    expect(contentSha256(roundTripped)).toBe(contentSha256(document));
  });

  it('changes when any leaf changes', () => {
    expect(contentSha256({ a: ['x'] })).not.toBe(contentSha256({ a: ['y'] }));
  });
});

describe('sha256HexOfText', () => {
  it('equals node:crypto over the same UTF-8 text (the primitive Indiana hashed with before M1-08)', () => {
    for (const text of [
      '',
      'abc',
      'Reneé Pack ≠ “quotes” ’ 😀',
      JSON.stringify({ version: 1, motionText: 'HB 1065 - Niemeyer - 3rd Reading', positions: [] }),
    ]) {
      expect(sha256HexOfText(text)).toBe(createHash('sha256').update(text).digest('hex'));
    }
  });
});
