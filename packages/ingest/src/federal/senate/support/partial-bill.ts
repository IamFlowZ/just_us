// TODO(M1-08): consolidate with common/ (M1-04's extracted `ensurePartialBill`, request C2.6).
import { bills, type DatabaseExecutor, upsertBySourceKey } from '@just-us/db';
import {
  type BillKey,
  billChamber,
  billDisplayIdentifier,
  billSlug,
  billSourceId,
  billWebUrl,
} from './bill-types.js';

/** What a vote knows about the bill it links to. */
export interface PartialBillInput {
  readonly key: BillKey;
  readonly sessionId: string;
  readonly title: string;
  readonly officialTitle: string | null;
}

/** The linked bill row. */
export interface EnsuredPartialBill {
  readonly billId: string;
  /** True when this call inserted the partial row. */
  readonly created: boolean;
}

/**
 * Insert-if-absent of a partial federal bill (`upsertBySourceKey` with `managedColumns: []`): level
 * 'federal', source 'congress_gov' (the bill's canonical source, so M1-04's hydration upsert lands
 * on the same row), the M1-04 source id / slug / identifier formats, the type's chamber, title,
 * official title, the congress.gov bill page as `source_url` (M1-04's `billWebUrl`, so a partial
 * row is the same whichever branch creates it), and `detail_fetched_at` null. An existing row,
 * partial or hydrated, is never modified; M1-04's hydration overwrites the partial row later.
 */
export async function ensurePartialBill(
  executor: DatabaseExecutor,
  input: PartialBillInput,
): Promise<EnsuredPartialBill> {
  const [upserted] = await upsertBySourceKey(
    executor,
    bills,
    [
      {
        level: 'federal',
        source: 'congress_gov',
        sourceId: billSourceId(input.key),
        sessionId: input.sessionId,
        chamber: billChamber(input.key),
        billType: input.key.type,
        number: input.key.number,
        identifier: billDisplayIdentifier(input.key),
        slug: billSlug(input.key),
        title: input.title,
        officialTitle: input.officialTitle,
        sourceUrl: billWebUrl(input.key),
        detailFetchedAt: null,
      },
    ],
    { managedColumns: [] },
  );
  if (upserted === undefined) {
    throw new Error(`upsertBySourceKey returned no row for bill ${billSourceId(input.key)}`);
  }
  return { billId: upserted.id, created: upserted.outcome === 'inserted' };
}
