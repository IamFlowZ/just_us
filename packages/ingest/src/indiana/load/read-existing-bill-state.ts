/**
 * What the database already holds for one bill (design §3.10): its stored `detail_fetched_at` (bulk
 * stale guard) and `source_updated_at` (`unchanged` tally), its live votes' content hashes (changed
 * / unchanged tallies), and the resolutions of its live positions (the resolver's sticky "previous"
 * tier).
 */
import {
  bills,
  type DatabaseExecutor,
  legislators,
  notRemoved,
  votePositions,
  votes,
} from '@just-us/db';
import { and, eq, isNotNull } from 'drizzle-orm';
import { normalizeNameKey } from '../map/names.js';
import type { PreviousPositionResolutions } from '../resolve/resolve-vote-positions.js';

/** The stored state of one bill. */
export interface ExistingBillState {
  readonly billId: string;
  /** ISO instant, or null. */
  readonly storedSourceUpdatedAt: string | null;
  /**
   * ISO instant the stored detail was fetched (API page time, or a bulk archive's Generated At), or
   * null. Unlike `updated_at`, it moves when upstream adds a vote, so the bulk stale guard uses it.
   */
  readonly storedDetailFetchedAt: string | null;
  /** Live votes: source_id → content_sha256. */
  readonly voteContentHashes: ReadonlyMap<string, string | null>;
  readonly previous: PreviousPositionResolutions;
}

/** One round of reads for a bill; null when the bill is new. Live rows only (`notRemoved`). */
export async function readExistingBillState(
  executor: DatabaseExecutor,
  billSourceId: string,
): Promise<ExistingBillState | null> {
  const [bill] = await executor
    .select({
      id: bills.id,
      sourceUpdatedAt: bills.sourceUpdatedAt,
      detailFetchedAt: bills.detailFetchedAt,
    })
    .from(bills)
    .where(and(eq(bills.source, 'openstates'), eq(bills.sourceId, billSourceId)));
  if (bill === undefined) {
    return null;
  }
  const liveVotes = await executor
    .select({ sourceId: votes.sourceId, contentSha256: votes.contentSha256 })
    .from(votes)
    .where(and(eq(votes.source, 'openstates'), eq(votes.billId, bill.id), notRemoved(votes)));
  const resolvedPositions = await executor
    .select({
      voteSourceId: votes.sourceId,
      voterName: votePositions.voterName,
      legislatorId: legislators.id,
      personId: legislators.sourceId,
    })
    .from(votePositions)
    .innerJoin(votes, and(eq(votes.id, votePositions.voteId), notRemoved(votes)))
    .innerJoin(legislators, eq(legislators.id, votePositions.legislatorId))
    .where(
      and(
        eq(votes.source, 'openstates'),
        eq(votes.billId, bill.id),
        notRemoved(votePositions),
        isNotNull(votePositions.legislatorId),
      ),
    );
  const byVote = new Map<string, Map<string, { legislatorId: string; personId: string }>>();
  for (const position of resolvedPositions) {
    const byName = byVote.get(position.voteSourceId) ?? new Map();
    byName.set(normalizeNameKey(position.voterName), {
      legislatorId: position.legislatorId,
      personId: position.personId,
    });
    byVote.set(position.voteSourceId, byName);
  }
  return {
    billId: bill.id,
    storedSourceUpdatedAt: bill.sourceUpdatedAt?.toISOString() ?? null,
    storedDetailFetchedAt: bill.detailFetchedAt?.toISOString() ?? null,
    voteContentHashes: new Map(liveVotes.map((vote) => [vote.sourceId, vote.contentSha256])),
    previous: { byVote },
  };
}
