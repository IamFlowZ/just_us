/**
 * Loads one mapped bill (design §3.10, §4.3 step 6, M1-10 §4.5) in one transaction: the bill, its
 * three child sets, its vote set and each vote's positions. Nothing is deleted: children and votes
 * that vanished upstream are marked `removed_at` and restored in place if they come back.
 */
import {
  billActions,
  bills,
  billVersions,
  type ChildSetReplacement,
  countChildSetOutcomes,
  type DatabaseExecutor,
  type LoadOutcomeCounts,
  markRowsRemoved,
  notRemoved,
  recomputeLatestActions,
  replaceChildSet,
  sponsorships,
  type UpsertOutcome,
  upsertBySourceKey,
  votePositions,
  votes,
  withTransaction,
} from '@just-us/db';
import { and, eq, inArray, isNotNull, sql } from 'drizzle-orm';
import { LATEST_ACTION_TIE_BREAK_BY_SOURCE } from '../../common/latest-action-rule.js';
import { OpenStatesVoteKeyConflictError, type VoteKeyConflict } from '../errors.js';
import type { BillBundle } from '../map/map-bill.js';
import type { ExistingBillState } from './read-existing-bill-state.js';
import {
  type IndianaDigestOutcome,
  latestVersionKey,
  reconcileIndianaDigest,
} from './reconcile-indiana-digest.js';

/** Bill columns the Indiana ingest owns; status and significance belong to later stages. */
export const INDIANA_BILL_MANAGED_COLUMNS = [
  'level',
  'sessionId',
  'chamber',
  'billType',
  'number',
  'identifier',
  'slug',
  'title',
  'subjects',
  'introducedOn',
  'latestActionOn',
  'latestActionText',
  'detailFetchedAt',
  'sourceUrl',
  'sourceUpdatedAt',
  'raw',
] as const;
const SPONSORSHIP_MANAGED_COLUMNS = [
  'legislatorId',
  'sponsorName',
  'role',
  'isPrimary',
  'chamber',
] as const;
const ACTION_MANAGED_COLUMNS = [
  'sequence',
  'actedOn',
  'actedAt',
  'chamber',
  'description',
  'classification',
  'raw',
] as const;
/** Not the text columns: M3 fetches and owns `text_content`, `text_sha256`, `text_fetched_at`. */
const VERSION_MANAGED_COLUMNS = ['sequence', 'name', 'publishedOn', 'links', 'textUrl'] as const;
/** Not significance: M4 owns it. */
export const INDIANA_VOTE_MANAGED_COLUMNS = [
  'level',
  'chamber',
  'sessionId',
  'billId',
  'rollCallNumber',
  'votedOn',
  'votedAt',
  'question',
  'motionKind',
  'motionClassification',
  'result',
  'passed',
  'yesCount',
  'noCount',
  'presentCount',
  'notVotingCount',
  'sourceUrl',
  'contentSha256',
  'raw',
] as const;
const POSITION_MANAGED_COLUMNS = ['legislatorId', 'voterName', 'option', 'rawOption'] as const;

/**
 * First key of the per-bill lock ("JU" plus this card's number). It serialises writers of one bill,
 * which `markRowsRemoved` leaves to its caller (M1-10 §3.6), like `replaceChildSet`'s own lock.
 */
export const INDIANA_BILL_ADVISORY_LOCK_NAMESPACE = 0x4a55_0106;

/** Outcomes of one child set. */
export type ChildSetCounts = LoadOutcomeCounts;

/** An incoming vote key that was removed under another bill and is restored under this one (P6). */
export interface MovedVote {
  readonly voteKey: string;
  /** The other bill's source id; null if that vote had no bill. */
  readonly fromBillSourceId: string | null;
}

/** What one bill load did. */
export interface BillLoadOutcome {
  readonly billId: string;
  readonly billOutcome: UpsertOutcome;
  readonly sponsorships: ChildSetCounts;
  readonly actions: ChildSetCounts;
  /**
   * The in-transaction recompute rewrote latest_action_* (M2-18 U1). False in steady state: true
   * means the mapper's rule and the SQL rule disagreed, which is a bug to file.
   */
  readonly latestActionCorrected: boolean;
  readonly versions: ChildSetCounts;
  /** What happened to the bill's LSA digest (M2-11). */
  readonly digest: IndianaDigestOutcome;
  /** Summed over the bill's votes. */
  readonly positions: ChildSetCounts;
  /** Only when the bundle carried a vote set. */
  readonly votesProvided: boolean;
  readonly votesInserted: number;
  /** Live before, different content hash. */
  readonly votesChanged: number;
  /** Live before, same content hash. */
  readonly votesUnchanged: number;
  readonly votesRestored: number;
  readonly votesRemoved: number;
  /** `votes.source_id` of the votes marked removed, for the log. */
  readonly removedVoteKeys: readonly string[];
  /** Incoming votes restored here after being removed under another bill (M1-08 P6). */
  readonly movedVotes: readonly MovedVote[];
}

const ZERO_COUNTS: ChildSetCounts = {
  inserted: 0,
  updated: 0,
  unchanged: 0,
  restored: 0,
  removed: 0,
};

function addCounts(left: ChildSetCounts, right: ChildSetCounts): ChildSetCounts {
  return {
    inserted: left.inserted + right.inserted,
    updated: left.updated + right.updated,
    unchanged: left.unchanged + right.unchanged,
    restored: left.restored + right.restored,
    removed: left.removed + right.removed,
  };
}

function toCounts(replacement: ChildSetReplacement): ChildSetCounts {
  return countChildSetOutcomes(replacement);
}

/**
 * Incoming vote keys that are live under a different bill. A removed row elsewhere is no conflict:
 * the vote vanished from that bill upstream, so this bill may take it over (it is restored here).
 */
async function findVoteKeysHeldElsewhere(
  transaction: DatabaseExecutor,
  billId: string,
  voteKeys: readonly string[],
): Promise<readonly VoteKeyConflict[]> {
  if (voteKeys.length === 0) {
    return [];
  }
  return transaction
    .select({ voteKey: votes.sourceId, heldByBillSourceId: bills.sourceId })
    .from(votes)
    .leftJoin(bills, eq(bills.id, votes.billId))
    .where(
      and(
        eq(votes.source, 'openstates'),
        inArray(votes.sourceId, [...voteKeys]),
        notRemoved(votes),
        sql`${votes.billId} is distinct from ${billId}`,
      ),
    );
}

/**
 * Incoming vote keys that exist REMOVED under a different bill: the only case in which this bill may
 * take a vote over (the upsert restores it here, moving its bill). Reads removed rows on purpose
 * (M1-10 §4.6 rule 3): a move must be logged and counted, never silent.
 */
async function findVotesMovingHere(
  transaction: DatabaseExecutor,
  billId: string,
  voteKeys: readonly string[],
): Promise<readonly MovedVote[]> {
  if (voteKeys.length === 0) {
    return [];
  }
  return transaction
    .select({ voteKey: votes.sourceId, fromBillSourceId: bills.sourceId })
    .from(votes)
    .leftJoin(bills, eq(bills.id, votes.billId))
    .where(
      and(
        eq(votes.source, 'openstates'),
        inArray(votes.sourceId, [...voteKeys]),
        isNotNull(votes.removedAt),
        sql`${votes.billId} is distinct from ${billId}`,
      ),
    )
    .orderBy(votes.sourceId);
}

/**
 * In one transaction (after the per-bill advisory lock):
 *  1. upsertBySourceKey(bills) → the bill id;
 *  2. replaceChildSet for sponsorships, actions and versions (keyed by `source_key`), the bill's
 *     latest action re-checked against its live actions (`recomputeLatestActions`, M2-18), then the
 *     bill's LSA digest onto its latest live version (`reconcileIndianaDigest`, M2-11);
 *  3. when the bundle carries votes: an incoming key that is live under another bill throws
 *     OpenStatesVoteKeyConflictError, rolling the whole bill back (the step counts a load-conflict)
 *     rather than moving the vote here and back on the other bill's next load; an incoming key that
 *     is REMOVED under another bill is a move (P6): it is reported in `movedVotes`; then
 *     markRowsRemoved(votes, scope = this bill's Open States votes, keep = the incoming keys), so
 *     a vote that vanished upstream is marked, never deleted, and no other bill's votes are in
 *     scope; upsertBySourceKey(votes) restores a vote that comes back; then
 *     replaceChildSet(vote_positions) per vote. A removed vote's positions stay as they are
 *     (readers hide them through the vote). A bundle without votes leaves stored votes untouched.
 */
export async function loadBillBundle(
  executor: DatabaseExecutor,
  bundle: BillBundle,
  existing: ExistingBillState | null,
): Promise<BillLoadOutcome> {
  return withTransaction(executor, async (transaction) => {
    await transaction.execute(
      sql`select pg_advisory_xact_lock(${INDIANA_BILL_ADVISORY_LOCK_NAMESPACE}, hashtext(${bundle.bill.sourceId}))`,
    );
    const [bill] = await upsertBySourceKey(transaction, bills, [bundle.bill], {
      managedColumns: INDIANA_BILL_MANAGED_COLUMNS,
    });
    if (bill === undefined) {
      throw new Error(`loadBillBundle: no row for ${bundle.bill.sourceId}`);
    }
    const billId = bill.id;
    const sponsorshipCounts = toCounts(
      await replaceChildSet(transaction, {
        table: sponsorships,
        parentColumn: sponsorships.billId,
        childKeyColumn: sponsorships.sourceKey,
        parentId: billId,
        rows: bundle.sponsorships.map((row) => ({ ...row, billId })),
        managedColumns: SPONSORSHIP_MANAGED_COLUMNS,
      }),
    );
    const actionCounts = toCounts(
      await replaceChildSet(transaction, {
        table: billActions,
        parentColumn: billActions.billId,
        childKeyColumn: billActions.sourceKey,
        parentId: billId,
        rows: bundle.actions.map((row) => ({ ...row, billId })),
        managedColumns: ACTION_MANAGED_COLUMNS,
      }),
    );
    // The live action set is now exactly the incoming set, so the mapper's latest action should
    // already match; a change here means the mapper and the SQL rule disagree (counted, M2-18 U1).
    const latestActionRecompute = await recomputeLatestActions(transaction, {
      tieBreak: LATEST_ACTION_TIE_BREAK_BY_SOURCE.openstates,
      scope: { kind: 'bill', billId },
    });
    const versionReplacement = await replaceChildSet(transaction, {
      table: billVersions,
      parentColumn: billVersions.billId,
      childKeyColumn: billVersions.sourceKey,
      parentId: billId,
      rows: bundle.versions.map((row) => ({ ...row, billId })),
      managedColumns: VERSION_MANAGED_COLUMNS,
    });
    // After the replace, the incoming set is exactly the bill's live version set.
    const digestOutcome = await reconcileIndianaDigest(transaction, {
      billId,
      versionIdsByKey: new Map(versionReplacement.rows.map((row) => [row.childKey, row.id])),
      latestVersionKey: latestVersionKey(bundle.versions),
      digest: bundle.digest,
    });
    const base = {
      billId,
      billOutcome: bill.outcome,
      sponsorships: sponsorshipCounts,
      actions: actionCounts,
      latestActionCorrected: latestActionRecompute.changed > 0,
      versions: toCounts(versionReplacement),
      digest: digestOutcome,
    };
    if (bundle.votes === null) {
      return {
        ...base,
        positions: ZERO_COUNTS,
        votesProvided: false,
        votesInserted: 0,
        votesChanged: 0,
        votesUnchanged: 0,
        votesRestored: 0,
        votesRemoved: 0,
        removedVoteKeys: [],
        movedVotes: [],
      };
    }

    const incomingKeys = bundle.votes.map((vote) => vote.vote.sourceId);
    const heldElsewhere = await findVoteKeysHeldElsewhere(transaction, billId, incomingKeys);
    if (heldElsewhere.length > 0) {
      throw new OpenStatesVoteKeyConflictError(bundle.bill.sourceId, heldElsewhere);
    }
    const movedVotes = await findVotesMovingHere(transaction, billId, incomingKeys);
    const { removedKeys } = await markRowsRemoved(transaction, {
      table: votes,
      scope: [
        { column: votes.source, value: 'openstates' },
        { column: votes.billId, value: billId },
      ],
      keyColumn: votes.sourceId,
      keepKeys: incomingKeys,
    });
    const upsertedVotes = await upsertBySourceKey(
      transaction,
      votes,
      bundle.votes.map((vote) => ({ ...vote.vote, billId })),
      { managedColumns: INDIANA_VOTE_MANAGED_COLUMNS },
    );
    let positionCounts = ZERO_COUNTS;
    let votesChanged = 0;
    let votesUnchanged = 0;
    for (const [index, upserted] of upsertedVotes.entries()) {
      const vote = bundle.votes[index];
      if (vote === undefined) {
        throw new Error(`loadBillBundle: vote ${index} of ${bundle.bill.sourceId} is missing`);
      }
      const storedHash = existing?.voteContentHashes.get(upserted.sourceId);
      if (upserted.outcome !== 'inserted' && upserted.outcome !== 'restored') {
        if (storedHash !== undefined && storedHash === vote.vote.contentSha256) {
          votesUnchanged += 1;
        } else {
          votesChanged += 1;
        }
      }
      positionCounts = addCounts(
        positionCounts,
        toCounts(
          await replaceChildSet(transaction, {
            table: votePositions,
            parentColumn: votePositions.voteId,
            childKeyColumn: votePositions.voterKey,
            parentId: upserted.id,
            rows: vote.positions.map((position) => ({ ...position, voteId: upserted.id })),
            managedColumns: POSITION_MANAGED_COLUMNS,
          }),
        ),
      );
    }
    return {
      ...base,
      positions: positionCounts,
      votesProvided: true,
      votesInserted: upsertedVotes.filter((vote) => vote.outcome === 'inserted').length,
      votesChanged,
      votesUnchanged,
      votesRestored: upsertedVotes.filter((vote) => vote.outcome === 'restored').length,
      votesRemoved: removedKeys.length,
      removedVoteKeys: removedKeys,
      movedVotes,
    };
  });
}

/** True when a Postgres unique violation (SQLSTATE 23505) is in the error or its cause chain. */
export function isUniqueViolation(error: unknown): boolean {
  const UNIQUE_VIOLATION = '23505';
  const MAX_CAUSE_DEPTH = 8;
  let current: unknown = error;
  for (let depth = 0; depth < MAX_CAUSE_DEPTH && current instanceof Error; depth += 1) {
    if ('code' in current && current.code === UNIQUE_VIOLATION) {
      return true;
    }
    current = current.cause;
  }
  return false;
}
