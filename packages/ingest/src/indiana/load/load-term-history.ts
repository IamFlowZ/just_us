/**
 * M2-17 §4.4: writes one legislator's term-history plan in one transaction. A re-dated term is a
 * correction of the natural key `(legislator_id, district_id, start_on)`: the stored row is marked
 * removed (scoped to the legislator and the Open States source_ref, so no other writer's terms are
 * touched) and the published row is upserted, which restores an earlier row with the same key.
 */
import {
  type DatabaseExecutor,
  markRowsRemoved,
  terms,
  upsertByNaturalKey,
  withTransaction,
} from '@just-us/db';
import type { PersonTermPlan, StoredIndianaTerm } from '../map/plan-term-history.js';
import { OPENSTATES_TERM_SOURCE_REF } from './load-people.js';
import { readStoredIndianaTerms } from './read-term-history-subjects.js';

/** What one legislator's write did. */
export interface PersonTermHistoryWrite {
  /** Derived rows marked removed (one per re-dated term). */
  readonly removed: number;
  /** Published rows inserted. */
  readonly inserted: number;
  /** Same-key rows whose sources or end changed. */
  readonly updated: number;
  /** Re-dates that restored an earlier removed row with the same key. */
  readonly restored: number;
}

/** The term columns the backfill owns on an upsert conflict. */
const TERM_HISTORY_MANAGED_COLUMNS = [
  'chamber',
  'party',
  'endOn',
  'sourceRef',
  'startSource',
  'endSource',
] as const;

function termFingerprint(term: StoredIndianaTerm): string {
  return JSON.stringify([
    term.termId,
    term.districtId,
    term.startOn,
    term.endOn,
    term.startSource,
    term.endSource,
  ]);
}

function sortedFingerprints(stored: readonly StoredIndianaTerm[]): readonly string[] {
  return stored.map(termFingerprint).toSorted();
}

/**
 * One withTransaction per legislator: re-read the legislator's live source_ref terms and throw Error if
 * they differ from plan.subject.terms (impossible under the run lock); markRowsRemoved({ table: terms,
 * scope: [legislatorId, sourceRef], keyColumn: terms.id, keepKeys: live ids − redated ids }) when
 * anything is re-dated; then upsertByNaturalKey(terms, rows of write ≠ 'none', { conflictTarget:
 * [legislatorId, districtId, startOn], managedColumns: [chamber, party, endOn, sourceRef, startSource,
 * endSource] }).
 * Precondition: some term has write ≠ 'none' (throws otherwise; the caller skips such plans).
 */
export async function loadPersonTermHistory(
  executor: DatabaseExecutor,
  plan: Extract<PersonTermPlan, { kind: 'planned' }>,
): Promise<PersonTermHistoryWrite> {
  const writes = plan.terms.filter((term) => term.write !== 'none');
  if (writes.length === 0) {
    throw new Error(
      `loadPersonTermHistory: the plan for ${plan.subject.slug} writes nothing; skip it instead`,
    );
  }
  const { legislatorId } = plan.subject;
  return withTransaction(executor, async (transaction) => {
    const live = await readStoredIndianaTerms(transaction, legislatorId);
    const expected = sortedFingerprints(plan.subject.terms);
    const actual = sortedFingerprints(live);
    if (JSON.stringify(expected) !== JSON.stringify(actual)) {
      throw new Error(
        `loadPersonTermHistory: the stored terms of ${plan.subject.slug} changed between plan and write (another writer without the Indiana run lock?)`,
      );
    }
    const redatedIds = new Set(
      writes.filter((term) => term.write === 'redate').map((term) => term.stored.termId),
    );
    const removed =
      redatedIds.size === 0
        ? 0
        : (
            await markRowsRemoved(transaction, {
              table: terms,
              scope: [
                { column: terms.legislatorId, value: legislatorId },
                { column: terms.sourceRef, value: OPENSTATES_TERM_SOURCE_REF },
              ],
              keyColumn: terms.id,
              keepKeys: live.map((term) => term.termId).filter((termId) => !redatedIds.has(termId)),
            })
          ).removedKeys.length;
    const upserted = await upsertByNaturalKey(
      transaction,
      terms,
      writes.map((term) => ({ ...term.next, sourceRef: OPENSTATES_TERM_SOURCE_REF })),
      {
        conflictTarget: [terms.legislatorId, terms.districtId, terms.startOn],
        managedColumns: TERM_HISTORY_MANAGED_COLUMNS,
      },
    );
    return {
      removed,
      inserted: upserted.inserted,
      updated: upserted.updated,
      restored: upserted.restored,
    };
  });
}
