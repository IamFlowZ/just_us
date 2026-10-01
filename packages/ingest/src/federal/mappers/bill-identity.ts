/** The identity columns of a federal bill row, from its key. Pure. */
import {
  type BillKey,
  billDisplayIdentifier,
  billSlug,
  billSourceId,
  billTypeEntry,
} from '../bill-types.js';
import type { BillIdentityRow } from './records.js';

/** level, source, source_id, session, chamber of origin, type, number, identifier, slug. */
export function billIdentityRow(key: BillKey, sessionId: string): BillIdentityRow {
  return {
    level: 'federal',
    source: 'congress_gov',
    sourceId: billSourceId(key),
    sessionId,
    chamber: billTypeEntry(key.type).chamber,
    billType: key.type,
    number: key.number,
    identifier: billDisplayIdentifier(key),
    slug: billSlug(key),
  };
}
