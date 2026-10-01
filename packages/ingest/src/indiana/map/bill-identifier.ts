/** Indiana bill identifiers ('HB 1001', 'SJR 2', 'hb 0164') → type, number and display form. */
import { err, ok, type Result } from '@just-us/shared';
import { INDIANA_BILL_TYPES, type IndianaBillType } from '../constants.js';

const INDIANA_BILL_IDENTIFIER_PATTERN = /^(HB|SB|HJR|SJR|HCR|SCR|HR|SR)\s*0*(\d{1,5})$/i;

/** A parsed Indiana bill identifier. */
export interface IndianaBillIdentifier {
  /** 'hb' */
  readonly billType: IndianaBillType;
  /** 1001 */
  readonly number: number;
  /** 'HB 1001' */
  readonly display: string;
}

function isIndianaBillType(value: string): value is IndianaBillType {
  return (INDIANA_BILL_TYPES as readonly string[]).includes(value);
}

/** 'HB 1001' → { 'hb', 1001, 'HB 1001' }; 'hb 0164' → { 'hb', 164, 'HB 164' }; anything else → Err. */
export function parseIndianaBillIdentifier(
  identifier: string,
): Result<IndianaBillIdentifier, string> {
  const match = INDIANA_BILL_IDENTIFIER_PATTERN.exec(identifier.trim());
  const [, typeText, numberText] = match ?? [];
  if (typeText === undefined || numberText === undefined) {
    return err(`"${identifier}" is not an Indiana bill identifier`);
  }
  const billType = typeText.toLowerCase();
  const number = Number(numberText);
  if (!isIndianaBillType(billType) || number < 1) {
    return err(`"${identifier}" is not an Indiana bill identifier`);
  }
  return ok({ billType, number, display: `${billType.toUpperCase()} ${number}` });
}
