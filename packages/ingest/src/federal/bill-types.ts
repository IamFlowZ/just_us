/**
 * The eight federal bill types and the keys derived from them (source ids, slugs, display
 * identifiers, congress.gov URLs). Pure.
 */
import type { Chamber } from '@just-us/db';
import { formatOrdinal } from './ordinal.js';

/**
 * `apiCode` is what Congress.gov JSON carries; `code` is `bills.bill_type` and the API path segment;
 * `display` is the printed prefix; `webPath` is congress.gov's bill page segment.
 */
export const BILL_TYPES = [
  { apiCode: 'HR', code: 'hr', display: 'H.R.', chamber: 'house', webPath: 'house-bill' },
  { apiCode: 'S', code: 's', display: 'S.', chamber: 'senate', webPath: 'senate-bill' },
  {
    apiCode: 'HJRES',
    code: 'hjres',
    display: 'H.J.Res.',
    chamber: 'house',
    webPath: 'house-joint-resolution',
  },
  {
    apiCode: 'SJRES',
    code: 'sjres',
    display: 'S.J.Res.',
    chamber: 'senate',
    webPath: 'senate-joint-resolution',
  },
  {
    apiCode: 'HCONRES',
    code: 'hconres',
    display: 'H.Con.Res.',
    chamber: 'house',
    webPath: 'house-concurrent-resolution',
  },
  {
    apiCode: 'SCONRES',
    code: 'sconres',
    display: 'S.Con.Res.',
    chamber: 'senate',
    webPath: 'senate-concurrent-resolution',
  },
  {
    apiCode: 'HRES',
    code: 'hres',
    display: 'H.Res.',
    chamber: 'house',
    webPath: 'house-resolution',
  },
  {
    apiCode: 'SRES',
    code: 'sres',
    display: 'S.Res.',
    chamber: 'senate',
    webPath: 'senate-resolution',
  },
] as const satisfies ReadonlyArray<{
  readonly apiCode: string;
  readonly code: string;
  readonly display: string;
  readonly chamber: Chamber;
  readonly webPath: string;
}>;

/** One row of {@link BILL_TYPES}. */
export type BillTypeEntry = (typeof BILL_TYPES)[number];
/** `bills.bill_type` for a federal bill: 'hr' | 's' | 'hjres' | … */
export type BillTypeCode = BillTypeEntry['code'];

/** A federal bill's identity: congress, type and number. */
export interface BillKey {
  readonly congress: number;
  readonly type: BillTypeCode;
  readonly number: number;
}

const POSITIVE_INTEGER_TEXT = /^[1-9]\d*$/;
/** 'H R 5103', 'H RES 1530', 'S J RES 7', 'H CON RES 14': letters (spaces allowed), then the number. */
const CLERK_LEGISLATION_NUMBER = /^([A-Z][A-Z ]*?)\s*(\d+)$/;
/** '119-hr-1234' */
const BILL_SOURCE_ID = /^(\d+)-([a-z]+)-(\d+)$/;

/** The entry for an API code, case-insensitively ('HR' and 'hr' both work); undefined otherwise. */
export function findBillTypeByApiCode(apiCode: string): BillTypeEntry | undefined {
  const upper = apiCode.trim().toUpperCase();
  return BILL_TYPES.find((entry) => entry.apiCode === upper);
}

/**
 * The type whose `display` equals `display` exactly ('H.Con.Res.', senate.gov's `document_type`);
 * undefined for anything else ('PN', 'S.Amdt.', 's.').
 */
export function findBillTypeByDisplay(display: string): BillTypeEntry | undefined {
  return BILL_TYPES.find((candidate) => candidate.display === display);
}

/** The entry for a `bills.bill_type` code. */
export function billTypeEntry(code: BillTypeCode): BillTypeEntry {
  const entry = BILL_TYPES.find((candidate) => candidate.code === code);
  if (entry === undefined) {
    throw new RangeError(`Unknown federal bill type code "${code}"`);
  }
  return entry;
}

/** Parses a positive integer written in decimal ('0012' and '12a' are rejected). */
export function parsePositiveInteger(text: string): number | undefined {
  const trimmed = text.trim();
  if (!POSITIVE_INTEGER_TEXT.test(trimmed)) {
    return undefined;
  }
  const value = Number(trimmed);
  return Number.isSafeInteger(value) ? value : undefined;
}

/** A key from an API type code and a number string, or undefined when either is not a bill's. */
export function billKeyFromParts(
  congress: number,
  apiCode: string,
  numberText: string,
): BillKey | undefined {
  const entry = findBillTypeByApiCode(apiCode);
  const number = parsePositiveInteger(numberText);
  if (entry === undefined || number === undefined) {
    return undefined;
  }
  return { congress, type: entry.code, number };
}

/**
 * Clerk `legis-num` → key: the letters with spaces removed are an API code. 'QUORUM', an empty
 * value, or a non-bill document give undefined.
 */
export function parseClerkLegislationNumber(value: string, congress: number): BillKey | undefined {
  const match = CLERK_LEGISLATION_NUMBER.exec(value.trim().toUpperCase());
  if (match === null) {
    return undefined;
  }
  const [, letters = '', digits = ''] = match;
  return billKeyFromParts(congress, letters.replaceAll(' ', ''), digits);
}

/** '119-hr-1234': `bills.source_id`. */
export function billSourceId(key: BillKey): string {
  return `${key.congress}-${key.type}-${key.number}`;
}

/** The inverse of {@link billSourceId}; undefined for anything else. */
export function parseBillSourceId(sourceId: string): BillKey | undefined {
  const match = BILL_SOURCE_ID.exec(sourceId);
  if (match === null) {
    return undefined;
  }
  const [, congressText = '', type = '', numberText = ''] = match;
  const entry = BILL_TYPES.find((candidate) => candidate.code === type);
  const congress = parsePositiveInteger(congressText);
  const number = parsePositiveInteger(numberText);
  if (entry === undefined || congress === undefined || number === undefined) {
    return undefined;
  }
  return { congress, type: entry.code, number };
}

/** 'hr-1234-119': `bills.slug`. */
export function billSlug(key: BillKey): string {
  return `${key.type}-${key.number}-${key.congress}`;
}

/** 'H.R. 1234': `bills.identifier`. */
export function billDisplayIdentifier(key: BillKey): string {
  return `${billTypeEntry(key.type).display} ${key.number}`;
}

/** Chamber of origin: 'house' for H.* types, 'senate' for S.* types. */
export function billChamber(key: BillKey): Chamber {
  return billTypeEntry(key.type).chamber;
}

/** 'https://www.congress.gov/bill/119th-congress/house-bill/1234' (the `legislationUrl` shape). */
export function billWebUrl(key: BillKey): string {
  const entry = billTypeEntry(key.type);
  return `https://www.congress.gov/bill/${formatOrdinal(key.congress)}-congress/${entry.webPath}/${key.number}`;
}

/** 'bill/119/hr/1234': the API path (relative to the v3 base). */
export function billApiPath(key: BillKey): string {
  return `bill/${key.congress}/${key.type}/${key.number}`;
}

/** True when two keys name the same bill. */
export function isSameBill(left: BillKey, right: BillKey): boolean {
  return (
    left.congress === right.congress && left.type === right.type && left.number === right.number
  );
}
