/**
 * The vote page's two queries (design §5.3, V1–V2). Only `raw->'roll_call_vote'->'tie_breaker'` is
 * read from a Senate vote's raw payload. V2 finds each voter's seat at the vote's date with a lateral
 * lookup on the legislator's live terms, and checks the other chamber for M2-08's wrong-Johnson guard.
 */
import {
  bills,
  type Chamber,
  type DatabaseExecutor,
  districts,
  type GovernmentLevel,
  legislativeSessions,
  legislators,
  notRemoved,
  type SourceSystem,
  terms,
  type VoteOption,
  votePositions,
  votes,
} from '@just-us/db';
import { and, asc, desc, eq, gte, isNull, lte, ne, or, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { anyOf } from './any-of.js';
import type { PageSelection } from './page-selection.js';
import type { VoteSourceKey } from './route-keys.js';

/** V1: one row per live vote, with its bill. */
export interface VoteRootRow {
  readonly id: string;
  readonly level: GovernmentLevel;
  readonly chamber: Chamber;
  readonly sessionIdentifier: string;
  readonly sessionName: string;
  readonly congressSession: number | null;
  readonly rollCallNumber: number | null;
  readonly source: SourceSystem;
  readonly sourceId: string;
  readonly votedOn: string;
  readonly votedAt: Date | null;
  readonly question: string;
  readonly motionKind: string | null;
  readonly description: string | null;
  readonly result: string;
  readonly passed: boolean | null;
  readonly majorityRequirement: string | null;
  readonly yesCount: number;
  readonly noCount: number;
  readonly presentCount: number;
  readonly notVotingCount: number;
  readonly amendmentNumber: string | null;
  /** Unparsed jsonb. */
  readonly documents: unknown;
  readonly sourceUrl: string | null;
  /** senate_gov only: raw->'roll_call_vote'->'tie_breaker', unparsed. */
  readonly rawTieBreaker: unknown;
  readonly billSlug: string | null;
  readonly billLevel: GovernmentLevel | null;
  readonly billSessionIdentifier: string | null;
  readonly billType: string | null;
  readonly billNumber: number | null;
  readonly billIdentifier: string | null;
  readonly billTitle: string | null;
}

/** V2: one live position with its legislator and seat at the vote. */
export interface VotePositionRow {
  readonly voteId: string;
  readonly voterKey: string;
  readonly voterName: string;
  readonly option: VoteOption;
  readonly rawOption: string;
  readonly positionParty: string | null;
  readonly legislatorSlug: string | null;
  readonly legislatorDisplayName: string | null;
  readonly legislatorGivenName: string | null;
  readonly legislatorFamilyName: string | null;
  readonly legislatorParty: string | null;
  /** True when a live term in the vote's chamber covers voted_on (seat columns below may still be null). */
  readonly hasSeatAtVote: boolean;
  readonly seatDistrictNumber: number | null;
  readonly seatTermParty: string | null;
  readonly seatedInOtherChamber: boolean;
}

/** Everything the vote assembler needs. */
export interface VotePageRows {
  readonly votes: readonly VoteRootRow[];
  readonly positions: readonly VotePositionRow[];
}

/** V1. */
export async function queryVoteRoots(
  executor: DatabaseExecutor,
  selection: PageSelection<VoteSourceKey>,
): Promise<readonly VoteRootRow[]> {
  const voteSessions = alias(legislativeSessions, 'vote_sessions');
  const billSessions = alias(legislativeSessions, 'bill_sessions');
  const keyFilter =
    selection.kind === 'all'
      ? undefined
      : sql`(${votes.source}, ${votes.sourceId}) in (select * from unnest(${sql.param(
          selection.keys.map((key) => key.source),
        )}::source_system[], ${sql.param(selection.keys.map((key) => key.sourceId))}::text[]))`;
  return executor
    .select({
      id: votes.id,
      level: votes.level,
      chamber: votes.chamber,
      sessionIdentifier: voteSessions.identifier,
      sessionName: voteSessions.name,
      congressSession: votes.congressSession,
      rollCallNumber: votes.rollCallNumber,
      source: votes.source,
      sourceId: votes.sourceId,
      votedOn: votes.votedOn,
      votedAt: votes.votedAt,
      question: votes.question,
      motionKind: votes.motionKind,
      description: votes.description,
      result: votes.result,
      passed: votes.passed,
      majorityRequirement: votes.majorityRequirement,
      yesCount: votes.yesCount,
      noCount: votes.noCount,
      presentCount: votes.presentCount,
      notVotingCount: votes.notVotingCount,
      amendmentNumber: votes.amendmentNumber,
      documents: sql<unknown>`${votes.documents}`,
      sourceUrl: votes.sourceUrl,
      rawTieBreaker: sql<unknown>`case when ${votes.source} = 'senate_gov' then ${votes.raw} -> 'roll_call_vote' -> 'tie_breaker' end`,
      billSlug: bills.slug,
      billLevel: bills.level,
      billSessionIdentifier: billSessions.identifier,
      billType: bills.billType,
      billNumber: bills.number,
      billIdentifier: bills.identifier,
      billTitle: bills.title,
    })
    .from(votes)
    .innerJoin(voteSessions, eq(voteSessions.id, votes.sessionId))
    .leftJoin(bills, eq(bills.id, votes.billId))
    .leftJoin(billSessions, eq(billSessions.id, bills.sessionId))
    .where(and(notRemoved(votes), keyFilter))
    .orderBy(
      asc(votes.level),
      asc(voteSessions.identifier),
      asc(votes.chamber),
      sql`${votes.congressSession} nulls first`,
      sql`${votes.rollCallNumber} nulls last`,
      asc(votes.source),
      asc(votes.sourceId),
    );
}

/** V2: live positions on the live votes `voteIds`, with the seat each voter held at the vote. */
export async function queryVotePositions(
  executor: DatabaseExecutor,
  voteIds: readonly string[],
): Promise<readonly VotePositionRow[]> {
  const OTHER_TERMS_ALIAS = 'other_terms';
  const otherTerms = alias(terms, OTHER_TERMS_ALIAS);
  // The live term in the vote's chamber covering voted_on; the latest start wins if two overlap.
  const seat = executor
    .select({
      seatFound: sql<boolean>`true`.as('seat_found'),
      districtNumber: sql<number | null>`${districts.number}`.as('district_number'),
      termParty: sql<string | null>`${terms.party}`.as('term_party'),
    })
    .from(terms)
    .innerJoin(districts, eq(districts.id, terms.districtId))
    .where(
      and(
        eq(terms.legislatorId, votePositions.legislatorId),
        notRemoved(terms),
        eq(terms.chamber, votes.chamber),
        lte(terms.startOn, votes.votedOn),
        or(isNull(terms.endOn), gte(terms.endOn, votes.votedOn)),
      ),
    )
    .orderBy(desc(terms.startOn))
    .limit(1)
    .as('seat');
  const seatedInOtherChamber = sql<boolean>`exists (
    select 1 from ${terms} as ${sql.identifier(OTHER_TERMS_ALIAS)}
    where ${otherTerms.legislatorId} = ${votePositions.legislatorId}
      and ${isNull(otherTerms.removedAt)}
      and ${ne(otherTerms.chamber, votes.chamber)}
      and ${otherTerms.startOn} <= ${votes.votedOn}
      and (${otherTerms.endOn} is null or ${otherTerms.endOn} >= ${votes.votedOn}))`;
  return executor
    .select({
      voteId: votePositions.voteId,
      voterKey: votePositions.voterKey,
      voterName: votePositions.voterName,
      option: votePositions.option,
      rawOption: votePositions.rawOption,
      positionParty: votePositions.party,
      legislatorSlug: legislators.slug,
      legislatorDisplayName: legislators.displayName,
      legislatorGivenName: legislators.givenName,
      legislatorFamilyName: legislators.familyName,
      legislatorParty: legislators.party,
      hasSeatAtVote: sql<boolean>`coalesce(${seat.seatFound}, false)`,
      seatDistrictNumber: seat.districtNumber,
      seatTermParty: seat.termParty,
      seatedInOtherChamber,
    })
    .from(votePositions)
    .innerJoin(votes, and(eq(votes.id, votePositions.voteId), notRemoved(votes)))
    .leftJoin(legislators, eq(legislators.id, votePositions.legislatorId))
    .leftJoinLateral(seat, sql`true`)
    .where(and(anyOf(votePositions.voteId, voteIds), notRemoved(votePositions)))
    .orderBy(asc(votePositions.voteId), asc(votePositions.voterKey));
}

/** V1–V2 for the selected votes: two statements whatever the number of votes. */
export async function queryVotePageRows(
  executor: DatabaseExecutor,
  selection: PageSelection<VoteSourceKey>,
): Promise<VotePageRows> {
  const roots = await queryVoteRoots(executor, selection);
  const positions = await queryVotePositions(
    executor,
    roots.map((root) => root.id),
  );
  return { votes: roots, positions };
}
