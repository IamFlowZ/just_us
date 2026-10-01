// TODO(M1-08): consolidate with common/ (M1-04's BILL_TYPES and key formatters). The formats below
// must stay identical to M1-04's: `bills` rows are shared, and a second slug or source-id format
// would break the (source, source_id) and slug unique constraints.
import type { Chamber } from '@just-us/db';
import { congressOrdinal } from './calendar.js';

/** congress.gov's bill pages: `${base}/119th-congress/house-bill/1234`. */
const CONGRESS_GOV_BILL_PAGES = 'https://www.congress.gov/bill' as const;

/**
 * The eight federal bill types. `code` is bills.bill_type; `display` is exactly senate.gov's
 * `document_type` (and Congress.gov's display form); `webPath` is congress.gov's bill page segment.
 */
export const BILL_TYPES = [
  { code: 'hr', display: 'H.R.', chamber: 'house', webPath: 'house-bill' },
  { code: 's', display: 'S.', chamber: 'senate', webPath: 'senate-bill' },
  { code: 'hjres', display: 'H.J.Res.', chamber: 'house', webPath: 'house-joint-resolution' },
  { code: 'sjres', display: 'S.J.Res.', chamber: 'senate', webPath: 'senate-joint-resolution' },
  {
    code: 'hconres',
    display: 'H.Con.Res.',
    chamber: 'house',
    webPath: 'house-concurrent-resolution',
  },
  {
    code: 'sconres',
    display: 'S.Con.Res.',
    chamber: 'senate',
    webPath: 'senate-concurrent-resolution',
  },
  { code: 'hres', display: 'H.Res.', chamber: 'house', webPath: 'house-resolution' },
  { code: 'sres', display: 'S.Res.', chamber: 'senate', webPath: 'senate-resolution' },
] as const satisfies ReadonlyArray<{
  readonly code: string;
  readonly display: string;
  readonly chamber: Chamber;
  readonly webPath: string;
}>;

/** One row of {@link BILL_TYPES}. */
export type BillTypeEntry = (typeof BILL_TYPES)[number];
/** bills.bill_type for a federal bill. */
export type BillTypeCode = BillTypeEntry['code'];

/** Identifies a federal bill. */
export interface BillKey {
  readonly congress: number;
  readonly type: BillTypeCode;
  readonly number: number;
}

function billTypeEntry(code: BillTypeCode): BillTypeEntry {
  const entry = BILL_TYPES.find((candidate) => candidate.code === code);
  if (entry === undefined) {
    throw new RangeError(`Unknown bill type code "${code}"`);
  }
  return entry;
}

/** The type whose `display` equals `display` exactly ('H.Con.Res.'); undefined otherwise. */
export function findBillTypeByDisplay(display: string): BillTypeEntry | undefined {
  return BILL_TYPES.find((candidate) => candidate.display === display);
}

/** bills.source_id: '119-hr-1234'. */
export function billSourceId(key: BillKey): string {
  return `${key.congress}-${key.type}-${key.number}`;
}

/** bills.slug: 'hr-1234-119'. */
export function billSlug(key: BillKey): string {
  return `${key.type}-${key.number}-${key.congress}`;
}

/** bills.identifier: 'H.R. 1234'. */
export function billDisplayIdentifier(key: BillKey): string {
  return `${billTypeEntry(key.type).display} ${key.number}`;
}

/** Chamber of origin: 'house' for H.* types, 'senate' for S.* types. */
export function billChamber(key: BillKey): Chamber {
  return billTypeEntry(key.type).chamber;
}

/**
 * bills.source_url, exactly as M1-04 writes it for a bill (`billWebUrl`, the `legislationUrl`
 * shape): 'https://www.congress.gov/bill/119th-congress/house-bill/1234'.
 */
export function billWebUrl(key: BillKey): string {
  return `${CONGRESS_GOV_BILL_PAGES}/${congressOrdinal(key.congress)}-congress/${billTypeEntry(key.type).webPath}/${key.number}`;
}
