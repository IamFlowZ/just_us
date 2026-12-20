/**
 * The legislator page's four queries (design §5.1, L1–L4): the edge of the read model. Each child
 * query is one SQL text in both selection modes (`legislator_id = any($ids::uuid[])`), and every
 * `order by` ends on a unique key so rebuilds are byte-identical. `notRemoved` is applied to every
 * removable table on each join path.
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
  sponsorships,
  terms,
  type VoteOption,
  votePositions,
  votes,
} from '@just-us/db';
import { and, asc, desc, eq, isNull, lte, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { anyOf, anyText } from './any-of.js';
import type { LegislatorPageLimits } from './legislator-page-limits.js';
import type { PageSelection } from './page-selection.js';

/** L1: one row per legislator. */
export interface LegislatorRootRow {
  readonly id: string;
  readonly slug: string;
  readonly displayName: string;
  /** legislators.family_name (M2-15: the index's name order). */
  readonly familyName: string | null;
  readonly level: GovernmentLevel;
  readonly party: string | null;
  readonly websiteUrl: string | null;
}

/** L2: one live term with its district. */
export interface LegislatorTermRow {
  readonly legislatorId: string;
  readonly chamber: Chamber;
  readonly party: string | null;
  readonly startOn: string;
  readonly endOn: string | null;
  readonly districtCode: string;
  readonly districtName: string;
  readonly districtNumber: number | null;
}

/** L3: one of a legislator's most recent live, non-withdrawn sponsorships in a role. */
export interface LegislatorSponsorshipRow {
  readonly legislatorId: string;
  /** As stored; the assembler narrows it. */
  readonly role: string;
  readonly roleTotal: number;
  readonly rankInRole: number;
  readonly sourceKey: string;
  readonly sponsoredOn: string | null;
  readonly introducedOn: string | null;
  readonly billSlug: string;
  readonly billLevel: GovernmentLevel;
  readonly billSessionIdentifier: string;
  readonly billType: string;
  readonly billNumber: number;
  readonly billIdentifier: string;
  readonly billTitle: string;
  readonly sessionName: string;
}

/** L4: one of a legislator's most recent live positions on live votes. */
export interface LegislatorVoteRow {
  readonly legislatorId: string;
  readonly voteTotal: number;
  readonly recencyRank: number;
  readonly level: GovernmentLevel;
  readonly chamber: Chamber;
  readonly sessionIdentifier: string;
  readonly congressSession: number | null;
  readonly rollCallNumber: number | null;
  readonly sourceId: string;
  readonly votedOn: string;
  readonly question: string;
  readonly description: string | null;
  readonly result: string;
  readonly passed: boolean | null;
  readonly option: VoteOption;
  readonly rawOption: string;
  readonly billSlug: string | null;
  readonly billLevel: GovernmentLevel | null;
  readonly billSessionIdentifier: string | null;
  readonly billType: string | null;
  readonly billNumber: number | null;
  readonly billIdentifier: string | null;
  readonly billTitle: string | null;
}

/** Everything the legislator assembler needs. */
export interface LegislatorPageRows {
  readonly legislators: readonly LegislatorRootRow[];
  readonly terms: readonly LegislatorTermRow[];
  readonly sponsorships: readonly LegislatorSponsorshipRow[];
  readonly votes: readonly LegislatorVoteRow[];
}

/** L1. */
export async function queryLegislatorRoots(
  executor: DatabaseExecutor,
  selection: PageSelection<string>,
): Promise<readonly LegislatorRootRow[]> {
  return executor
    .select({
      id: legislators.id,
      slug: legislators.slug,
      displayName: legislators.displayName,
      familyName: legislators.familyName,
      level: legislators.level,
      party: legislators.party,
      websiteUrl: legislators.websiteUrl,
    })
    .from(legislators)
    .where(selection.kind === 'all' ? undefined : anyText(legislators.slug, selection.keys))
    .orderBy(asc(legislators.slug));
}

/** L2. */
export async function queryLegislatorTerms(
  executor: DatabaseExecutor,
  legislatorIds: readonly string[],
): Promise<readonly LegislatorTermRow[]> {
  return executor
    .select({
      legislatorId: terms.legislatorId,
      chamber: terms.chamber,
      party: terms.party,
      startOn: terms.startOn,
      endOn: terms.endOn,
      districtCode: districts.code,
      districtName: districts.name,
      districtNumber: districts.number,
    })
    .from(terms)
    .innerJoin(districts, eq(districts.id, terms.districtId))
    .where(and(anyOf(terms.legislatorId, legislatorIds), notRemoved(terms)))
    .orderBy(
      asc(terms.legislatorId),
      desc(terms.startOn),
      asc(districts.code),
      asc(districts.cycle),
    );
}

/** L3: the top `perRole` sponsorships per (legislator, role), with the role's total. */
export async function queryLegislatorSponsorships(
  executor: DatabaseExecutor,
  legislatorIds: readonly string[],
  sponsorshipsPerRole: number,
): Promise<readonly LegislatorSponsorshipRow[]> {
  // Same ordering as geo's listRecentSponsorships, so the lookup and the page agree.
  const ranked = executor
    .select({
      legislatorId: sql<string>`${sponsorships.legislatorId}`.as('legislator_id'),
      role: sponsorships.role,
      roleTotal:
        sql<number>`(count(*) over (partition by ${sponsorships.legislatorId}, ${sponsorships.role}))::int`.as(
          'role_total',
        ),
      rankInRole: sql<number>`(row_number() over (
          partition by ${sponsorships.legislatorId}, ${sponsorships.role}
          order by coalesce(${sponsorships.sponsoredOn}, ${bills.introducedOn}) desc nulls last,
                   ${bills.latestActionOn} desc nulls last, ${bills.identifier}, ${bills.slug},
                   ${sponsorships.sourceKey}))::int`.as('rank_in_role'),
      sourceKey: sponsorships.sourceKey,
      sponsoredOn: sponsorships.sponsoredOn,
      introducedOn: bills.introducedOn,
      billSlug: sql<string>`${bills.slug}`.as('bill_slug'),
      billLevel: sql<GovernmentLevel>`${bills.level}`.as('bill_level'),
      billSessionIdentifier: sql<string>`${legislativeSessions.identifier}`.as(
        'bill_session_identifier',
      ),
      billType: bills.billType,
      billNumber: sql<number>`${bills.number}`.as('bill_number'),
      billIdentifier: sql<string>`${bills.identifier}`.as('bill_identifier'),
      billTitle: sql<string>`${bills.title}`.as('bill_title'),
      sessionName: sql<string>`${legislativeSessions.name}`.as('session_name'),
    })
    .from(sponsorships)
    .innerJoin(bills, eq(bills.id, sponsorships.billId))
    .innerJoin(legislativeSessions, eq(legislativeSessions.id, bills.sessionId))
    .where(
      and(
        anyOf(sponsorships.legislatorId, legislatorIds),
        notRemoved(sponsorships),
        isNull(sponsorships.withdrawnOn),
      ),
    )
    .as('ranked_sponsorships');
  return executor
    .select()
    .from(ranked)
    .where(lte(ranked.rankInRole, sponsorshipsPerRole))
    .orderBy(asc(ranked.legislatorId), asc(ranked.role), asc(ranked.rankInRole));
}

/** L4: the top `recentVotes` positions per legislator, with the legislator's total. */
export async function queryLegislatorVotes(
  executor: DatabaseExecutor,
  legislatorIds: readonly string[],
  recentVotes: number,
): Promise<readonly LegislatorVoteRow[]> {
  const voteSessions = alias(legislativeSessions, 'vote_sessions');
  const billSessions = alias(legislativeSessions, 'bill_sessions');
  // Same ordering as geo's listRecentVotePositions, so the lookup and the page agree.
  const ranked = executor
    .select({
      legislatorId: sql<string>`${votePositions.legislatorId}`.as('legislator_id'),
      voteTotal: sql<number>`(count(*) over (partition by ${votePositions.legislatorId}))::int`.as(
        'vote_total',
      ),
      recencyRank: sql<number>`(row_number() over (
          partition by ${votePositions.legislatorId}
          order by ${votes.votedOn} desc, ${votes.votedAt} desc nulls last,
                   ${votes.rollCallNumber} desc nulls last, ${votes.sourceId},
                   ${votePositions.voterKey}))::int`.as('recency_rank'),
      level: votes.level,
      chamber: votes.chamber,
      sessionIdentifier: sql<string>`${voteSessions.identifier}`.as('session_identifier'),
      congressSession: votes.congressSession,
      rollCallNumber: votes.rollCallNumber,
      sourceId: votes.sourceId,
      votedOn: votes.votedOn,
      question: votes.question,
      description: votes.description,
      result: votes.result,
      passed: votes.passed,
      option: votePositions.option,
      rawOption: votePositions.rawOption,
      billSlug: sql<string | null>`${bills.slug}`.as('bill_slug'),
      billLevel: sql<GovernmentLevel | null>`${bills.level}`.as('bill_level'),
      billSessionIdentifier: sql<string | null>`${billSessions.identifier}`.as(
        'bill_session_identifier',
      ),
      billType: bills.billType,
      billNumber: sql<number | null>`${bills.number}`.as('bill_number'),
      billIdentifier: sql<string | null>`${bills.identifier}`.as('bill_identifier'),
      billTitle: sql<string | null>`${bills.title}`.as('bill_title'),
    })
    .from(votePositions)
    .innerJoin(votes, and(eq(votes.id, votePositions.voteId), notRemoved(votes)))
    .innerJoin(voteSessions, eq(voteSessions.id, votes.sessionId))
    .leftJoin(bills, eq(bills.id, votes.billId))
    .leftJoin(billSessions, eq(billSessions.id, bills.sessionId))
    .where(and(anyOf(votePositions.legislatorId, legislatorIds), notRemoved(votePositions)))
    .as('ranked_votes');
  return executor
    .select()
    .from(ranked)
    .where(lte(ranked.recencyRank, recentVotes))
    .orderBy(asc(ranked.legislatorId), asc(ranked.recencyRank));
}

/** L1–L4 for the selected legislators: four statements whatever the number of legislators. */
export async function queryLegislatorPageRows(
  executor: DatabaseExecutor,
  limits: LegislatorPageLimits,
  selection: PageSelection<string>,
): Promise<LegislatorPageRows> {
  const roots = await queryLegislatorRoots(executor, selection);
  const ids = roots.map((root) => root.id);
  // Sequential on purpose: inside readSitePages all statements share one transaction's connection.
  const termRows = await queryLegislatorTerms(executor, ids);
  const sponsorshipRows = await queryLegislatorSponsorships(
    executor,
    ids,
    limits.sponsorshipsPerRole,
  );
  const voteRows = await queryLegislatorVotes(executor, ids, limits.recentVotes);
  return { legislators: roots, terms: termRows, sponsorships: sponsorshipRows, votes: voteRows };
}
