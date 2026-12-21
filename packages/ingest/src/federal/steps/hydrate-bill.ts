/**
 * `hydrateBill`: one bill's detail and present sub-resources → one transaction, with the §4.4
 * short-circuit when the source has not changed since the last hydration.
 */

import { SourceDataError } from '../../common/errors.js';
import type { ItemTag } from '../../common/item-results.js';
import { logRejectedUrls } from '../../common/rejected-url.js';
import { TRACKED_STATE_CODE } from '../../common/tracked-state.js';
import { type BillKey, billKeyFromParts, billSourceId, isSameBill } from '../bill-types.js';
import { mapHydratedBill } from '../mappers/bill-detail-mapper.js';
import type { StoredBill } from '../store/federal-reader.js';
import { type FederalDependencies, type ItemOutcome, loadedOutcome } from './step-runner.js';

/** One hydration request. */
export interface HydrateBillInput {
  readonly key: BillKey;
  readonly stored: StoredBill | undefined;
  /** Skip the short-circuit: we already know something (a tracked-state pair) is missing. */
  readonly force: boolean;
  readonly tag: Extract<ItemTag, 'hydrated' | 'refreshed'>;
  readonly sessionId: string;
  readonly legislatorIds: ReadonlyMap<string, string>;
}

function hasItems(container: { readonly count: number } | null | undefined): boolean {
  return container !== null && container !== undefined && container.count > 0;
}

/**
 * 1 request when unchanged (`updateDateIncludingText` equals the stored one: only
 * `detail_fetched_at` moves); otherwise the detail plus each announced sub-resource (all pages),
 * mapped purely and written in one transaction.
 */
export async function hydrateBill(
  deps: FederalDependencies,
  input: HydrateBillInput,
): Promise<ItemOutcome> {
  const { key, stored } = input;
  const detail = await deps.congressGov.getBill(key);
  const bill = detail.value;
  const detailKey = billKeyFromParts(bill.congress, bill.type, bill.number);
  if (detailKey === undefined || !isSameBill(detailKey, key)) {
    throw new SourceDataError({
      source: 'congress.gov',
      entity: 'bill',
      key: billSourceId(key),
      problem: `detail describes ${bill.congress}-${bill.type}-${bill.number}`,
    });
  }
  const updatedAt = new Date(bill.updateDateIncludingText);
  const fetchedAt = new Date(detail.meta.fetchedAt);
  if (
    !input.force &&
    stored !== undefined &&
    stored.detailFetchedAt !== null &&
    stored.sourceUpdatedAt?.getTime() === updatedAt.getTime()
  ) {
    await deps.writer.touchBillDetailFetchedAt(stored.id, fetchedAt);
    return loadedOutcome(
      { outcome: 'unchanged', removed: 0, restored: 0 },
      { tags: [input.tag], seenUpdate: updatedAt },
    );
  }
  const cosponsors =
    bill.cosponsors === null || bill.cosponsors === undefined
      ? []
      : (await deps.congressGov.listBillCosponsors(key)).items;
  const actions = hasItems(bill.actions) ? (await deps.congressGov.listBillActions(key)).items : [];
  const textVersions = hasItems(bill.textVersions)
    ? (await deps.congressGov.listBillTextVersions(key)).items
    : [];
  const summaries = hasItems(bill.summaries)
    ? (await deps.congressGov.listBillSummaries(key)).items
    : [];
  const record = mapHydratedBill(
    { key, detail, cosponsors, actions, textVersions, summaries },
    {
      sessionId: input.sessionId,
      legislatorIds: input.legislatorIds,
      stateCode: TRACKED_STATE_CODE,
    },
  );
  logRejectedUrls(deps.logger, record.bill.sourceId, record.rejectedUrls);
  const loaded = await deps.writer.loadHydratedBill(record, stored);
  return loadedOutcome(loaded, {
    tags: [input.tag],
    unresolved: record.unresolvedCount,
    deferredSummaries: record.deferredSummaryCount,
    seenUpdate: updatedAt,
    rejectedUrls: record.rejectedUrls.length,
  });
}
