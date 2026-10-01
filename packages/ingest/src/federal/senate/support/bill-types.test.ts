import { describe, expect, it } from 'vitest';
import {
  BILL_TYPES,
  billChamber,
  billDisplayIdentifier,
  billSlug,
  billSourceId,
  billWebUrl,
  findBillTypeByDisplay,
} from './bill-types.js';

describe('bill key formatters', () => {
  it('format source id, slug and display identifier like M1-04', () => {
    const key = { congress: 119, type: 'hr', number: 1234 } as const;
    expect(billSourceId(key)).toBe('119-hr-1234');
    expect(billSlug(key)).toBe('hr-1234-119');
    expect(billDisplayIdentifier(key)).toBe('H.R. 1234');
    expect(billChamber(key)).toBe('house');
  });

  it.each(BILL_TYPES)('round-trips $display', (entry) => {
    const key = { congress: 119, type: entry.code, number: 7 } as const;
    expect(findBillTypeByDisplay(entry.display)).toBe(entry);
    expect(billDisplayIdentifier(key)).toBe(`${entry.display} 7`);
    expect(billChamber(key)).toBe(entry.chamber);
  });

  it('formats source_url exactly like M1-04 (the congress.gov bill page)', () => {
    // The vectors of M1-04's bill-types.test.ts: a partial bill must be the same row whichever
    // branch creates it.
    expect(billWebUrl({ congress: 119, type: 'hr', number: 1234 })).toBe(
      'https://www.congress.gov/bill/119th-congress/house-bill/1234',
    );
    expect(billWebUrl({ congress: 121, type: 'sjres', number: 2 })).toBe(
      'https://www.congress.gov/bill/121st-congress/senate-joint-resolution/2',
    );
  });

  it.each([
    ['hr', 'house-bill'],
    ['s', 'senate-bill'],
    ['hjres', 'house-joint-resolution'],
    ['sjres', 'senate-joint-resolution'],
    ['hconres', 'house-concurrent-resolution'],
    ['sconres', 'senate-concurrent-resolution'],
    ['hres', 'house-resolution'],
    ['sres', 'senate-resolution'],
  ] as const)('links %s to congress.gov /%s/', (type, webPath) => {
    expect(billWebUrl({ congress: 119, type, number: 7 })).toBe(
      `https://www.congress.gov/bill/119th-congress/${webPath}/7`,
    );
  });

  it('does not recognise non-bill document types', () => {
    for (const display of ['PN', 'S.Amdt.', 'H.Amdt.', 'Treaty Doc.', '', 's.', 'H.R']) {
      expect(findBillTypeByDisplay(display)).toBeUndefined();
    }
  });
});
