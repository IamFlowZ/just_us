import { describe, expect, it } from 'vitest';
import { normalizePartyName } from './party.js';

describe('normalizePartyName', () => {
  it.each([
    ['R', 'Republican'],
    ['Republican', 'Republican'],
    ['D', 'Democratic'],
    ['Democrat', 'Democratic'],
    ['Democratic', 'Democratic'],
    ['I', 'Independent'],
    ['ID', 'Independent'],
    ['L', 'Libertarian'],
    [' Green ', 'Green'],
    ['', null],
    ['   ', null],
    [null, null],
    [undefined, null],
    ['constructor', 'constructor'],
    // Merged from M1-05's copy (deleted by M1-08).
    [' R ', 'Republican'],
    ['toString', 'toString'],
  ])('%s → %s', (raw, expected) => {
    expect(normalizePartyName(raw)).toBe(expected);
  });
});
