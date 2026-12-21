/**
 * Bills: a partial row with its sponsorships (discovery), or a hydrated row with every child set
 * (hydration), each in one transaction. Child sets are replaced with soft deletes (M1-10).
 */
import {
  billActions,
  bills,
  billVersions,
  type DatabaseExecutor,
  recomputeLatestActions,
  replaceChildSet,
  sponsorships,
  upsertBySourceKey,
  withTransaction,
} from '@just-us/db';
import { and, eq, inArray, isNotNull, or, sql } from 'drizzle-orm';
import { combineItemOutcome } from '../../common/item-results.js';
import { LATEST_ACTION_TIE_BREAK_BY_SOURCE } from '../../common/latest-action-rule.js';
import type { HydratedBillRecord } from '../mappers/bill-detail-mapper.js';
import type { PartialBillRecord } from '../mappers/member-legislation-mapper.js';
import { reconcileCrsSummaries } from './crs-summary-loader.js';
import { PARTIAL_BILL_MANAGED_COLUMNS, type StoredBill } from './federal-reader.js';
import { type LoadResult, UNCHANGED_LOAD } from './load-result.js';
import { isStoredChildSetEqual, isStoredRowEqual } from './row-diff.js';

/** What hydration owns on a bill: everything discovery knows plus the detail's bookkeeping. */
export const HYDRATED_BILL_MANAGED_COLUMNS = [
  ...PARTIAL_BILL_MANAGED_COLUMNS,
  'detailFetchedAt',
  'sourceUpdatedAt',
] as const;
/** What a sponsorship row carries from either loader. */
export const SPONSORSHIP_MANAGED_COLUMNS = [
  'legislatorId',
  'sponsorName',
  'role',
  'isPrimary',
  'chamber',
  'sponsoredOn',
  'withdrawnOn',
  'isOriginalCosponsor',
] as const;
/** What hydration owns on an action. */
export const ACTION_MANAGED_COLUMNS = [
  'sequence',
  'actedOn',
  'actedAt',
  'chamber',
  'description',
  'classification',
  'raw',
] as const;
/** What hydration owns on a version; `text_*` belong to M3's fetcher. */
export const VERSION_MANAGED_COLUMNS = [
  'sequence',
  'name',
  'publishedOn',
  'links',
  'textUrl',
] as const;

/** True when the stored partial row and its sponsorships already equal the record (no write needed). */
export function isPartialBillUnchanged(stored: StoredBill, record: PartialBillRecord): boolean {
  if (stored.partial === null) {
    return false;
  }
  return (
    isStoredRowEqual(stored.partial.row, record.bill, PARTIAL_BILL_MANAGED_COLUMNS) &&
    isStoredChildSetEqual(stored.partial.sponsorships, record.sponsorships, 'sourceKey', [
      'sourceKey',
      ...SPONSORSHIP_MANAGED_COLUMNS,
    ])
  );
}

/**
 * Discovery's write for a bill that is new or still partial. An unchanged record writes nothing (not
 * even a transaction). Never called for a hydrated bill: hydration owns its row and children.
 */
export async function loadPartialBill(
  executor: DatabaseExecutor,
  record: PartialBillRecord,
  stored: StoredBill | undefined,
): Promise<LoadResult> {
  if (stored !== undefined && isPartialBillUnchanged(stored, record)) {
    return UNCHANGED_LOAD;
  }
  return withTransaction(executor, async (transaction) => {
    const [bill] = await upsertBySourceKey(transaction, bills, [record.bill], {
      managedColumns: PARTIAL_BILL_MANAGED_COLUMNS,
    });
    if (bill === undefined) {
      throw new Error(`bill upsert for ${record.bill.sourceId} returned no row`);
    }
    const replaced = await replaceChildSet(transaction, {
      table: sponsorships,
      parentColumn: sponsorships.billId,
      childKeyColumn: sponsorships.sourceKey,
      parentId: bill.id,
      rows: record.sponsorships.map((sponsorship) => ({ ...sponsorship, billId: bill.id })),
      managedColumns: SPONSORSHIP_MANAGED_COLUMNS,
    });
    return {
      outcome: combineItemOutcome(bill.outcome, [replaced]),
      removed: replaced.removedCount,
      restored: replaced.restoredCount,
    };
  });
}

/**
 * Hydration's write, in one transaction: the bill, then sponsorships, actions and versions as sets
 * (soft deletes), the latest action re-checked against the live actions (M2-18), the M3 text columns reset only for versions whose `text_url` changed, then the CRS
 * summaries. A hydrated write always moves `detail_fetched_at`, so the outcome is `updated` (or
 * `inserted`).
 */
export async function loadHydratedBill(
  executor: DatabaseExecutor,
  record: HydratedBillRecord,
): Promise<LoadResult> {
  return withTransaction(executor, async (transaction) => {
    const [bill] = await upsertBySourceKey(transaction, bills, [record.bill], {
      managedColumns: HYDRATED_BILL_MANAGED_COLUMNS,
    });
    if (bill === undefined) {
      throw new Error(`bill upsert for ${record.bill.sourceId} returned no row`);
    }
    const billId = bill.id;
    const replacedSponsorships = await replaceChildSet(transaction, {
      table: sponsorships,
      parentColumn: sponsorships.billId,
      childKeyColumn: sponsorships.sourceKey,
      parentId: billId,
      rows: record.sponsorships.map((sponsorship) => ({ ...sponsorship, billId })),
      managedColumns: SPONSORSHIP_MANAGED_COLUMNS,
    });
    const replacedActions = await replaceChildSet(transaction, {
      table: billActions,
      parentColumn: billActions.billId,
      childKeyColumn: billActions.sourceKey,
      parentId: billId,
      rows: record.actions.map((action) => ({
        ...action,
        classification: [...action.classification],
        billId,
      })),
      managedColumns: ACTION_MANAGED_COLUMNS,
    });
    // The live action set is now exactly the incoming set, so this agrees with the mapper unless the
    // two rules drift apart (counted as latestActionsCorrected, M2-18 U1).
    const latestActionRecompute = await recomputeLatestActions(transaction, {
      tieBreak: LATEST_ACTION_TIE_BREAK_BY_SOURCE.congress_gov,
      scope: { kind: 'bill', billId },
    });
    // Reads removed versions too (the loaders' job): a restored version with a new URL is reset as well.
    const storedVersions = await transaction
      .select({ sourceKey: billVersions.sourceKey, textUrl: billVersions.textUrl })
      .from(billVersions)
      .where(eq(billVersions.billId, billId));
    const replacedVersions = await replaceChildSet(transaction, {
      table: billVersions,
      parentColumn: billVersions.billId,
      childKeyColumn: billVersions.sourceKey,
      parentId: billId,
      rows: record.versions.map((version) => ({ ...version, billId })),
      managedColumns: VERSION_MANAGED_COLUMNS,
    });
    const changedTextKeys = record.versions
      .filter((version) =>
        storedVersions.some(
          (stored) => stored.sourceKey === version.sourceKey && stored.textUrl !== version.textUrl,
        ),
      )
      .map((version) => version.sourceKey);
    if (changedTextKeys.length > 0) {
      await transaction
        .update(billVersions)
        .set({ textContent: null, textSha256: null, textFetchedAt: null, updatedAt: sql`now()` })
        .where(
          and(
            eq(billVersions.billId, billId),
            inArray(billVersions.sourceKey, changedTextKeys),
            or(
              isNotNull(billVersions.textContent),
              isNotNull(billVersions.textSha256),
              isNotNull(billVersions.textFetchedAt),
            ),
          ),
        );
    }
    const versionIdsByKey = new Map(replacedVersions.rows.map((row) => [row.childKey, row.id]));
    await reconcileCrsSummaries(transaction, versionIdsByKey, record.crsSummaries);
    const children = [replacedSponsorships, replacedActions, replacedVersions];
    return {
      outcome: combineItemOutcome(bill.outcome, children),
      removed: children.reduce((total, child) => total + child.removedCount, 0),
      restored: children.reduce((total, child) => total + child.restoredCount, 0),
      ...(latestActionRecompute.changed > 0 ? { latestActionCorrected: true as const } : {}),
    };
  });
}

/** The short-circuit: the source has not changed since the last hydration; record only that we looked. */
export async function touchBillDetailFetchedAt(
  executor: DatabaseExecutor,
  billId: string,
  fetchedAt: Date,
): Promise<void> {
  await executor.update(bills).set({ detailFetchedAt: fetchedAt }).where(eq(bills.id, billId));
}
