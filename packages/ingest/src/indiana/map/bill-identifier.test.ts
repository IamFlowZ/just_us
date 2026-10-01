import { describe, expect, it } from 'vitest';
import { parseIndianaBillIdentifier } from './bill-identifier.js';

describe('parseIndianaBillIdentifier', () => {
  it.each([
    ['HB 1001', 'hb', 1001, 'HB 1001'],
    ['HB1032', 'hb', 1032, 'HB 1032'],
    ['SJR 2', 'sjr', 2, 'SJR 2'],
    ['HCR 1', 'hcr', 1, 'HCR 1'],
    ['hb 0164', 'hb', 164, 'HB 164'],
    ['SB 164', 'sb', 164, 'SB 164'],
    ['SCR 1', 'scr', 1, 'SCR 1'],
    [' SR 19 ', 'sr', 19, 'SR 19'],
    ['HR 7', 'hr', 7, 'HR 7'],
    ['HJR 4', 'hjr', 4, 'HJR 4'],
  ])('%j → %s %i (%s)', (identifier, billType, number, display) => {
    expect(parseIndianaBillIdentifier(identifier)).toEqual({
      ok: true,
      value: { billType, number, display },
    });
  });

  it.each([
    'XB 1',
    'HB',
    'HB 0',
    'HB 123456',
    'H.B. 1001',
    'HB 1001A',
    '',
    'ocd-bill-in-2026-hb1065',
  ])('rejects %j', (identifier) => {
    expect(parseIndianaBillIdentifier(identifier).ok).toBe(false);
  });
});
