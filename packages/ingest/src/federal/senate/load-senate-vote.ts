import {
  countChildSetOutcomes,
  type Database,
  type LoadOutcomeCounts,
  type ManagedColumnKey,
  replaceChildSet,
  type UpsertOutcome,
  upsertBySourceKey,
  type VoteInsert,
  votePositions,
  votes,
  withTransaction,
} from '@just-us/db';
import { ensureCongressSession } from '../congress-session.js';
import { ensurePartialBill } from '../store/vote-loader.js';
import type { SenateBillReference, SenateVoteRecord } from './map-roll-call-vote.js';

/** Every votes column the Senate mapper knows; significance and removal are left to their owners. */
export const SENATE_VOTE_MANAGED_COLUMNS = [
  'level',
  'chamber',
  'sessionId',
  'billId',
  'rollCallNumber',
  'congressSession',
  'votedOn',
  'votedAt',
  'question',
  'motionKind',
  'description',
  'motionClassification',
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
] as const satisfies ReadonlyArray<ManagedColumnKey<typeof votes>>;

/** Every vote_positions column the Senate mapper knows. */
export const SENATE_POSITION_MANAGED_COLUMNS = [
  'legislatorId',
  'voterName',
  'option',
  'rawOption',
  'party',
] as const satisfies ReadonlyArray<ManagedColumnKey<typeof votePositions>>;

/** A linked bill row: its id and whether this load inserted it. */
interface EnsuredPartialBill {
  readonly billId: string;
  readonly created: boolean;
}

/** What loading one vote did. */
export interface LoadedSenateVote {
  readonly outcome: UpsertOutcome;
  /** Partial bill rows this load inserted (the linked bill and any other bill-type documents). */
  readonly billsCreated: number;
  /** Position rows: inserted / updated / unchanged / restored, plus removed. */
  readonly positions: LoadOutcomeCounts;
}

/**
 * One transaction per vote: ensure the partial bills (insert-if-absent; never touches an existing
 * bill) for the linked bill and every other bill-type document, upsert the vote on (senate_gov, '119-2-00244'), and replace its positions as a set keyed
 * by lis_member_id (vanished positions are marked removed, reappearing ones restored). A crash
 * leaves the vote fully old or fully new.
 */
export async function loadSenateVote(
  db: Database,
  record: SenateVoteRecord,
  sessionId: string,
): Promise<LoadedSenateVote> {
  return withTransaction(db, async (transaction) => {
    const ensureBill = async (reference: SenateBillReference): Promise<EnsuredPartialBill> =>
      ensurePartialBill(transaction, {
        key: reference.key,
        // A bill's session is its own Congress's row (the same as the vote's in practice).
        sessionId: await ensureCongressSession(transaction, reference.key.congress),
        title: reference.title,
        officialTitle: reference.officialTitle,
      });
    const bill = record.billLink === null ? null : await ensureBill(record.billLink);
    const otherBills: EnsuredPartialBill[] = [];
    for (const reference of record.otherBills) {
      otherBills.push(await ensureBill(reference));
    }
    const row: VoteInsert & { readonly source: 'senate_gov'; readonly sourceId: string } = {
      ...record.vote,
      motionClassification: [...record.vote.motionClassification],
      documents: [...record.vote.documents],
      sessionId,
      billId: bill?.billId ?? null,
    };
    const [upserted] = await upsertBySourceKey(transaction, votes, [row], {
      managedColumns: SENATE_VOTE_MANAGED_COLUMNS,
    });
    if (upserted === undefined) {
      throw new Error(`upsertBySourceKey returned no row for vote ${record.vote.sourceId}`);
    }
    const replacement = await replaceChildSet(transaction, {
      table: votePositions,
      parentColumn: votePositions.voteId,
      childKeyColumn: votePositions.voterKey,
      parentId: upserted.id,
      rows: record.positions.map((position) => ({ ...position, voteId: upserted.id })),
      managedColumns: SENATE_POSITION_MANAGED_COLUMNS,
    });
    return {
      outcome: upserted.outcome,
      billsCreated: [...(bill === null ? [] : [bill]), ...otherBills].filter(
        (ensured) => ensured.created,
      ).length,
      positions: countChildSetOutcomes(replacement),
    };
  });
}
