/**
 * Independent acceptance tests for `findBillTypeBySenateDocumentType`, `billKeyFromSenateDocument`
 * and `billKeyFromAmendmentTarget` (design §3.5), which decide when a Senate vote's document is a
 * bill we track. Derived from the design's BILL_TYPES table and the research inventory of observed
 * document_type / amendment_to_document_number values, independent of
 * senate-bill-reference.test.ts.
 */
import { describe, expect, it } from 'vitest';
import {
  billKeyFromAmendmentTarget,
  billKeyFromSenateDocument,
  findBillTypeBySenateDocumentType,
} from './senate-bill-reference.js';
import { BILL_TYPES } from './support/bill-types.js';

describe('findBillTypeBySenateDocumentType: all eight bill types round-trip', () => {
  it.each(BILL_TYPES)('$display -> code $code', ({ display, code }) => {
    expect(findBillTypeBySenateDocumentType(display)?.code).toBe(code);
  });

  it.each(['PN', 'S.Amdt.', 'H.Amdt.', 'Treaty Doc.', ''])(
    'non-bill document_type %s -> undefined',
    (documentType) => {
      expect(findBillTypeBySenateDocumentType(documentType)).toBeUndefined();
    },
  );
});

describe('billKeyFromSenateDocument', () => {
  it("('H.Con.Res.', '89', 119) resolves to the bill 119-hconres-89 (vote 244)", () => {
    const result = billKeyFromSenateDocument('H.Con.Res.', '89', 119);
    expect(result).toEqual({ ok: true, value: { congress: 119, type: 'hconres', number: 89 } });
  });

  it("a nomination ('PN', '999-1') is not a bill: null, not an error (vote 241)", () => {
    const result = billKeyFromSenateDocument('PN', '999-1', 119);
    expect(result).toEqual({ ok: true, value: null });
  });

  it("an amendment document ('S.Amdt.', '') is not a bill: null", () => {
    const result = billKeyFromSenateDocument('S.Amdt.', '', 119);
    expect(result).toEqual({ ok: true, value: null });
  });

  it('a treaty document is not a bill: null', () => {
    expect(billKeyFromSenateDocument('Treaty Doc.', '118-3', 119)).toEqual({
      ok: true,
      value: null,
    });
  });

  it("a bill type with a non-integer number ('S.', '12a') is an error, not silently dropped", () => {
    const result = billKeyFromSenateDocument('S.', '12a', 119);
    expect(result).toEqual({
      ok: false,
      error: { documentType: 'S.', documentNumber: '12a' },
    });
  });

  it("a bill type with a zero or negative number is also an error (not a 'positive integer')", () => {
    expect(billKeyFromSenateDocument('S.', '0', 119).ok).toBe(false);
  });

  it('the returned congress is whatever the caller passes (document_congress, when present)', () => {
    const result = billKeyFromSenateDocument('H.R.', '6500', 119);
    expect(result).toEqual({ ok: true, value: { congress: 119, type: 'hr', number: 6500 } });
  });
});

describe('billKeyFromAmendmentTarget', () => {
  it("'S. 4668' (vote 242's amendment target) resolves to the bill 119-s-4668", () => {
    expect(billKeyFromAmendmentTarget('S. 4668', 119)).toEqual({
      ok: true,
      value: { congress: 119, type: 's', number: 4668 },
    });
  });

  it("'H.R. 6644' (vote 00050's amendment target) resolves to the bill 119-hr-6644", () => {
    expect(billKeyFromAmendmentTarget('H.R. 6644', 119)).toEqual({
      ok: true,
      value: { congress: 119, type: 'hr', number: 6644 },
    });
  });

  it("an empty target ('', no amendment) is null, not an error", () => {
    expect(billKeyFromAmendmentTarget('', 119)).toEqual({ ok: true, value: null });
  });

  it("a nomination target ('PN1012') is null: not a bill display form at all", () => {
    expect(billKeyFromAmendmentTarget('PN1012', 119)).toEqual({ ok: true, value: null });
  });

  it("a treaty target ('Treaty Doc. 118-3') is null", () => {
    expect(billKeyFromAmendmentTarget('Treaty Doc. 118-3', 119)).toEqual({ ok: true, value: null });
  });

  it('a bill-shaped target with a bad number is an error', () => {
    const result = billKeyFromAmendmentTarget('S. 12a', 119);
    expect(result.ok).toBe(false);
  });

  it('collapses internal whitespace before matching (defensive against irregular spacing)', () => {
    expect(billKeyFromAmendmentTarget('S.   4668', 119)).toEqual({
      ok: true,
      value: { congress: 119, type: 's', number: 4668 },
    });
  });
});
