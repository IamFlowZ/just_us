import { describe, expect, it } from 'vitest';
import {
  BILL_TYPES,
  type BillKey,
  billApiPath,
  billChamber,
  billDisplayIdentifier,
  billKeyFromParts,
  billSlug,
  billSourceId,
  billWebUrl,
  findBillTypeByApiCode,
  findBillTypeByDisplay,
  parseBillSourceId,
  parseClerkLegislationNumber,
  parsePositiveInteger,
} from './bill-types.js';

describe('BILL_TYPES', () => {
  it('has the eight federal types with their chambers', () => {
    expect(BILL_TYPES.map((entry) => `${entry.code}:${entry.chamber}`)).toEqual([
      'hr:house',
      's:senate',
      'hjres:house',
      'sjres:senate',
      'hconres:house',
      'sconres:senate',
      'hres:house',
      'sres:senate',
    ]);
  });

  it.each(BILL_TYPES.map((entry) => [entry.apiCode, entry] as const))(
    '%s round-trips',
    (apiCode, entry) => {
      expect(findBillTypeByApiCode(apiCode)).toBe(entry);
      expect(findBillTypeByApiCode(apiCode.toLowerCase())).toBe(entry);
      const key: BillKey = { congress: 119, type: entry.code, number: 7 };
      expect(parseBillSourceId(billSourceId(key))).toEqual(key);
    },
  );

  it('rejects unknown codes', () => {
    expect(findBillTypeByApiCode('HAMDT')).toBeUndefined();
    expect(findBillTypeByApiCode('')).toBeUndefined();
  });
});

describe('keys', () => {
  const key: BillKey = { congress: 119, type: 'hr', number: 1234 };
  it('derives source id, slug, identifier, URLs', () => {
    expect(billSourceId(key)).toBe('119-hr-1234');
    expect(billSlug(key)).toBe('hr-1234-119');
    expect(billDisplayIdentifier(key)).toBe('H.R. 1234');
    expect(billDisplayIdentifier({ congress: 119, type: 'hconres', number: 14 })).toBe(
      'H.Con.Res. 14',
    );
    expect(billWebUrl(key)).toBe('https://www.congress.gov/bill/119th-congress/house-bill/1234');
    expect(billWebUrl({ congress: 121, type: 'sjres', number: 2 })).toBe(
      'https://www.congress.gov/bill/121st-congress/senate-joint-resolution/2',
    );
    expect(billApiPath(key)).toBe('bill/119/hr/1234');
  });

  it('builds keys from API parts only for bill types and positive integers', () => {
    expect(billKeyFromParts(119, 'HRES', '1530')).toEqual({
      congress: 119,
      type: 'hres',
      number: 1530,
    });
    expect(billKeyFromParts(119, 'HAMDT', '175')).toBeUndefined();
    expect(billKeyFromParts(119, 'HR', '0')).toBeUndefined();
    expect(billKeyFromParts(119, 'HR', '12a')).toBeUndefined();
  });

  it('parses only canonical source ids', () => {
    expect(parseBillSourceId('119-hr-01')).toBeUndefined();
    expect(parseBillSourceId('119-xx-1')).toBeUndefined();
    expect(parseBillSourceId('ocd-bill/abc')).toBeUndefined();
  });

  it('parses positive integers strictly', () => {
    expect(parsePositiveInteger(' 42 ')).toBe(42);
    expect(parsePositiveInteger('042')).toBeUndefined();
    expect(parsePositiveInteger('-1')).toBeUndefined();
    expect(parsePositiveInteger('99999999999999999999')).toBeUndefined();
  });
});

describe('parseClerkLegislationNumber', () => {
  it.each([
    ['H R 5103', { congress: 119, type: 'hr', number: 5103 }],
    ['H RES 1530', { congress: 119, type: 'hres', number: 1530 }],
    ['S J RES 7', { congress: 119, type: 'sjres', number: 7 }],
    ['H CON RES 14', { congress: 119, type: 'hconres', number: 14 }],
    ['s 2403', { congress: 119, type: 's', number: 2403 }],
  ])('%s', (value, expected) => {
    expect(parseClerkLegislationNumber(value, 119)).toEqual(expected);
  });

  it.each(['QUORUM', '', 'H AMDT 175', 'PN 12-3'])('%s → undefined', (value) => {
    expect(parseClerkLegislationNumber(value, 119)).toBeUndefined();
  });
});

// Cases merged from M1-05's copy of this module (deleted by M1-08).
describe('display lookups and chambers', () => {
  it.each(BILL_TYPES)('round-trips $display', (entry) => {
    const key: BillKey = { congress: 119, type: entry.code, number: 7 };
    expect(findBillTypeByDisplay(entry.display)).toBe(entry);
    expect(billDisplayIdentifier(key)).toBe(`${entry.display} 7`);
    expect(billChamber(key)).toBe(entry.chamber);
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
