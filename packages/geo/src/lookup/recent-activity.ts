/**
 * What a legislator did lately: sponsorships and floor-vote positions, newest first. SELECT only;
 * every removable table on each join path is filtered with notRemoved (docs/design/schema.md rule 6).
 */
import {
  bills,
  type Chamber,
  type DatabaseExecutor,
  notRemoved,
  sponsorships,
  type VoteOption,
  votePositions,
  votes,
} from '@just-us/db';
import { and, asc, desc, eq, isNull, sql } from 'drizzle-orm';

/** The most rows either list returns per legislator. */
export const MAX_RECENT_ACTIVITY_LIMIT = 50;

/** One bill a legislator sponsored or cosponsored. */
export interface RecentSponsorship {
  /** 'H.R. 1234' | 'HB 1001' */
  readonly billIdentifier: string;
  readonly billTitle: string;
  /** Disambiguates the session: 'hr-1234-119' | 'hb-1001-2026'. */
  readonly billSlug: string;
  /** As stored: sponsor | cosponsor | author | coauthor. */
  readonly role: string;
  readonly isPrimary: boolean;
  /** sponsorships.sponsored_on, else bills.introduced_on (Indiana rarely dates sponsorships); null if neither. */
  readonly activityOn: string | null;
}

/** How a legislator voted on one roll call. */
export interface RecentVotePosition {
  readonly votedOn: string;
  readonly chamber: Chamber;
  /** Source wording, e.g. 'On Passage', 'HB 1065 - Niemeyer - 3rd Reading'. */
  readonly question: string;
  /** Source wording. */
  readonly result: string;
  readonly option: VoteOption;
  /** Null: nominations, cloture, procedural votes. */
  readonly billIdentifier: string | null;
  readonly billTitle: string | null;
}

/** Throws RangeError unless 1 ≤ limit ≤ MAX_RECENT_ACTIVITY_LIMIT (a programmer error). */
function assertActivityLimit(limit: number): void {
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_RECENT_ACTIVITY_LIMIT) {
    throw new RangeError(
      `Recent activity limit must be an integer in 1..${MAX_RECENT_ACTIVITY_LIMIT}, got ${limit}`,
    );
  }
}

/**
 * Newest first by coalesce(sponsored_on, introduced_on), undated last; withdrawn and removed
 * sponsorships excluded. Ties break on the bill's latest action, then identifier, slug and source
 * key, so the order is total. limit ∈ 1..MAX_RECENT_ACTIVITY_LIMIT, else RangeError.
 */
export async function listRecentSponsorships(
  db: DatabaseExecutor,
  legislatorId: string,
  limit: number,
): Promise<ReadonlyArray<RecentSponsorship>> {
  assertActivityLimit(limit);
  const activityOn = sql<
    string | null
  >`coalesce(${sponsorships.sponsoredOn}, ${bills.introducedOn})`;
  const rows = await db
    .select({
      billIdentifier: bills.identifier,
      billTitle: bills.title,
      billSlug: bills.slug,
      role: sponsorships.role,
      isPrimary: sponsorships.isPrimary,
      activityOn,
    })
    .from(sponsorships)
    .innerJoin(bills, eq(bills.id, sponsorships.billId))
    .where(
      and(
        eq(sponsorships.legislatorId, legislatorId),
        isNull(sponsorships.withdrawnOn),
        notRemoved(sponsorships),
      ),
    )
    .orderBy(
      sql`${activityOn} desc nulls last`,
      sql`${bills.latestActionOn} desc nulls last`,
      asc(bills.identifier),
      asc(bills.slug),
      asc(sponsorships.sourceKey),
    )
    .limit(limit);
  return Object.freeze(rows.map((row) => Object.freeze(row)));
}

/**
 * Newest first by voted_on, then voted_at and roll-call number (nulls last), then the vote's
 * source id. Positions with legislator_id null never match. Removed positions, and positions on
 * removed votes, are excluded. Votes without a bill are kept (left join). limit ∈
 * 1..MAX_RECENT_ACTIVITY_LIMIT.
 */
export async function listRecentVotePositions(
  db: DatabaseExecutor,
  legislatorId: string,
  limit: number,
): Promise<ReadonlyArray<RecentVotePosition>> {
  assertActivityLimit(limit);
  const rows = await db
    .select({
      votedOn: votes.votedOn,
      chamber: votes.chamber,
      question: votes.question,
      result: votes.result,
      option: votePositions.option,
      billIdentifier: bills.identifier,
      billTitle: bills.title,
    })
    .from(votePositions)
    .innerJoin(votes, and(eq(votes.id, votePositions.voteId), notRemoved(votes)))
    .leftJoin(bills, eq(bills.id, votes.billId))
    .where(and(eq(votePositions.legislatorId, legislatorId), notRemoved(votePositions)))
    .orderBy(
      desc(votes.votedOn),
      sql`${votes.votedAt} desc nulls last`,
      sql`${votes.rollCallNumber} desc nulls last`,
      asc(votes.sourceId),
      asc(votePositions.voterKey),
    )
    .limit(limit);
  return Object.freeze(rows.map((row) => Object.freeze(row)));
}
