import { describe, expect, it } from 'vitest';
import { normalizePartyName } from './party.js';

describe('normalizePartyName', () => {
  it.each([
    ['R', 'Republican'],
    ['D', 'Democratic'],
    ['I', 'Independent'],
    ['Democrat', 'Democratic'],
    [' R ', 'Republican'],
    ['Green', 'Green'],
  ] as const)('%s → %s', (raw, expected) => {
    expect(normalizePartyName(raw)).toBe(expected);
  });

  it('maps blank to null and ignores prototype keys', () => {
    expect(normalizePartyName('')).toBeNull();
    expect(normalizePartyName('  ')).toBeNull();
    expect(normalizePartyName(null)).toBeNull();
    expect(normalizePartyName(undefined)).toBeNull();
    expect(normalizePartyName('toString')).toBe('toString');
  });
});
