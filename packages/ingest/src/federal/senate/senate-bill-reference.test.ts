import { describe, expect, it } from 'vitest';
import {
  billKeyFromAmendmentTarget,
  billKeyFromSenateDocument,
  findBillTypeBySenateDocumentType,
} from './senate-bill-reference.js';
import { BILL_TYPES } from './support/bill-types.js';

describe('findBillTypeBySenateDocumentType', () => {
  it.each(BILL_TYPES)('recognises $display', (entry) => {
    expect(findBillTypeBySenateDocumentType(entry.display)).toBe(entry);
  });

  it('ignores non-bill documents', () => {
    for (const documentType of ['PN', 'S.Amdt.', 'H.Amdt.', 'Treaty Doc.', '']) {
      expect(findBillTypeBySenateDocumentType(documentType)).toBeUndefined();
    }
  });
});

describe('billKeyFromSenateDocument', () => {
  it('maps every bill type', () => {
    expect(billKeyFromSenateDocument('H.Con.Res.', '89', 119)).toEqual({
      ok: true,
      value: { congress: 119, type: 'hconres', number: 89 },
    });
    expect(billKeyFromSenateDocument('S.J.Res.', '98', 119)).toEqual({
      ok: true,
      value: { congress: 119, type: 'sjres', number: 98 },
    });
    expect(billKeyFromSenateDocument('H.R.', '6500', 119)).toEqual({
      ok: true,
      value: { congress: 119, type: 'hr', number: 6500 },
    });
  });

  it('returns null for nominations, amendments and treaties', () => {
    expect(billKeyFromSenateDocument('PN', '999-1', 119)).toEqual({ ok: true, value: null });
    expect(billKeyFromSenateDocument('S.Amdt.', '', 119)).toEqual({ ok: true, value: null });
    expect(billKeyFromSenateDocument('Treaty Doc.', '118-3', 119)).toEqual({
      ok: true,
      value: null,
    });
  });

  it('rejects a bill type whose number is not a positive integer', () => {
    for (const documentNumber of ['12a', '', '0', '-3', '1.5']) {
      expect(billKeyFromSenateDocument('S.', documentNumber, 119)).toEqual({
        ok: false,
        error: { documentType: 'S.', documentNumber },
      });
    }
  });
});

describe('billKeyFromAmendmentTarget', () => {
  it('reads display + number', () => {
    expect(billKeyFromAmendmentTarget('S. 4668', 119)).toEqual({
      ok: true,
      value: { congress: 119, type: 's', number: 4668 },
    });
    expect(billKeyFromAmendmentTarget(' H.R.  6644 ', 119)).toEqual({
      ok: true,
      value: { congress: 119, type: 'hr', number: 6644 },
    });
  });

  it('returns null for empty, nomination and treaty targets', () => {
    for (const text of ['', 'PN1012', 'Treaty Doc. 118-3', 'S.Amdt. 12']) {
      expect(billKeyFromAmendmentTarget(text, 119)).toEqual({ ok: true, value: null });
    }
  });

  it('rejects a bill display with a bad number', () => {
    expect(billKeyFromAmendmentTarget('S. 12a', 119)).toEqual({
      ok: false,
      error: { documentType: 'S.', documentNumber: '12a' },
    });
  });
});
