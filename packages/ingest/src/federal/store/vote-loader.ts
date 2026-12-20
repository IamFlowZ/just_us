/**
 * House votes, one transaction each: ensure the referenced bill (partial, insert-if-absent), upsert
 * the vote, replace its tracked-state positions (soft deletes). `ensurePartialBill` is the shared
 * step M1-05's Senate loader reuses.
 */
import {
  type DatabaseExecutor,
  replaceChildSet,
  upsertBySourceKey,
  votePositions,
  votes,
  withTransaction,
} from '@just-us/db';
import { insertBillIfAbsent } from '../../common/ensure-partial-bill.js';
import { combineItemOutcome } from '../../common/item-results.js';
import type { BillKey } from '../bill-types.js';
import { mapVoteLinkedPartialBill } from '../mappers/member-legislation-mapper.js';
import type { MappedVote } from '../mappers/vote-common.js';
import type { LoadResult } from './load-result.js';

/** What both transports own on a vote row (`motion_kind`, `significance*` belong to later stages). */
export const HOUSE_VOTE_MANAGED_COLUMNS = [
  'level',
  'chamber',
  'sessionId',
  'billId',
  'rollCallNumber',
  'congressSession',
  'votedOn',
  'votedAt',
  'question',
  'result',
  'passed',
  'majorityRequirement',
  'yesCount',
  'noCount',
  'presentCount',
  'notVotingCount',
  'documentType',
  'documentNumber',
  'documents',
  'amendmentNumber',
  'sourceUrl',
  'sourceUpdatedAt',
  'contentSha256',
  'raw',
] as const;
/** The Clerk also knows the vote description; house-vote JSON does not, so it never clears it. */
export const CLERK_VOTE_MANAGED_COLUMNS = [...HOUSE_VOTE_MANAGED_COLUMNS, 'description'] as const;
/** What a position row carries. */
export const POSITION_MANAGED_COLUMNS = [
  'legislatorId',
  'voterName',
  'option',
  'rawOption',
  'party',
] as const;

/** A vote-linked bill to ensure (M1-05 §3.10). */
export interface PartialBillInput {
  readonly key: BillKey;
  readonly sessionId: string;
  /** House votes pass the display identifier; the Senate passes the document title. */
  readonly title: string;
  readonly officialTitle: string | null;
}

/**
 * Select by (congress_gov, source id) and insert the partial row only when absent: level federal,
 * the key's identity columns, `title`, `official_title`, `detail_fetched_at` null. Never updates an
 * existing (possibly hydrated) row. Run inside the vote's transaction, under the advisory lock.
 */
export function ensurePartialBill(
  transaction: DatabaseExecutor,
  input: PartialBillInput,
): Promise<{ readonly billId: string; readonly created: boolean }> {
  return insertBillIfAbsent(
    transaction,
    mapVoteLinkedPartialBill(input.key, {
      sessionId: input.sessionId,
      title: input.title,
      officialTitle: input.officialTitle,
    }),
  );
}

/** A loaded vote. */
export interface LoadedVote extends LoadResult {
  readonly createdBill: boolean;
}

/** Loads one roll call (either transport) in one transaction. */
export async function loadVote(executor: DatabaseExecutor, vote: MappedVote): Promise<LoadedVote> {
  return withTransaction(executor, async (transaction) => {
    const linked =
      vote.billReference === null
        ? { billId: null, created: false }
        : await insertBillIfAbsent(transaction, vote.billReference.partialBill);
    const [stored] = await upsertBySourceKey(
      transaction,
      votes,
      [{ ...vote.vote, billId: linked.billId, documents: [...vote.vote.documents] }],
      {
        managedColumns:
          vote.via === 'house-clerk' ? CLERK_VOTE_MANAGED_COLUMNS : HOUSE_VOTE_MANAGED_COLUMNS,
      },
    );
    if (stored === undefined) {
      throw new Error(`vote upsert for ${vote.vote.sourceId} returned no row`);
    }
    const replaced = await replaceChildSet(transaction, {
      table: votePositions,
      parentColumn: votePositions.voteId,
      childKeyColumn: votePositions.voterKey,
      parentId: stored.id,
      rows: vote.positions.map((position) => ({ ...position, voteId: stored.id })),
      managedColumns: POSITION_MANAGED_COLUMNS,
    });
    return {
      outcome: combineItemOutcome(stored.outcome, [replaced]),
      createdBill: linked.created,
      removed: replaced.removedCount,
      restored: replaced.restoredCount,
    };
  });
}
