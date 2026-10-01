import { err, ok, type Result } from '@just-us/shared';
import { type BillKey, type BillTypeEntry, findBillTypeByDisplay } from './support/bill-types.js';

const POSITIVE_INTEGER = /^[1-9]\d*$/;
const WHITESPACE_RUN = /\s+/g;
/** 'S. 4668' → ['S.', '4668']: the display form, one space, the number. */
const DISPLAY_AND_NUMBER = /^(.+) (\S+)$/;

/** A bill-type document or amendment target whose number is not a positive integer. */
export interface InvalidBillNumber {
  readonly documentType: string;
  readonly documentNumber: string;
}

/**
 * senate.gov's `document_type` is BILL_TYPES[].display verbatim ('S.', 'H.R.', 'H.Con.Res.' …).
 * PN, S.Amdt., H.Amdt., Treaty Doc. and '' are not bills → undefined.
 */
export function findBillTypeBySenateDocumentType(documentType: string): BillTypeEntry | undefined {
  return findBillTypeByDisplay(documentType.trim());
}

function toBillKey(
  entry: BillTypeEntry,
  documentNumber: string,
  congress: number,
  documentType: string,
): Result<BillKey, InvalidBillNumber> {
  const trimmed = documentNumber.trim();
  if (!POSITIVE_INTEGER.test(trimmed)) {
    return err({ documentType, documentNumber });
  }
  return ok({ congress, type: entry.code, number: Number(trimmed) });
}

/**
 * ('H.Con.Res.', '89', 119) → { congress: 119, type: 'hconres', number: 89 }; a non-bill type
 * ('PN', '999-1') → null; a bill type with a number that is not a positive integer ('S.', '12a')
 * → Err.
 */
export function billKeyFromSenateDocument(
  documentType: string,
  documentNumber: string,
  congress: number,
): Result<BillKey | null, InvalidBillNumber> {
  const entry = findBillTypeBySenateDocumentType(documentType);
  if (entry === undefined) {
    return ok(null);
  }
  return toBillKey(entry, documentNumber, congress, documentType);
}

/**
 * `amendment_to_document_number`: 'S. 4668' → key (display + ' ' + number); '' | 'PN1012' |
 * 'Treaty Doc. 118-3' → null. A bill display with a bad number → Err.
 */
export function billKeyFromAmendmentTarget(
  text: string,
  congress: number,
): Result<BillKey | null, InvalidBillNumber> {
  const collapsed = text.replace(WHITESPACE_RUN, ' ').trim();
  const match = DISPLAY_AND_NUMBER.exec(collapsed);
  if (match === null) {
    return ok(null);
  }
  const [, display = '', number = ''] = match;
  const entry = findBillTypeByDisplay(display);
  if (entry === undefined) {
    return ok(null);
  }
  return toBillKey(entry, number, congress, display);
}
