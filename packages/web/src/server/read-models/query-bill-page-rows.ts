/**
 * The bill page's six queries (design §5.2, B1–B6). Child queries filter with
 * `bill_id = any($ids::uuid[])`, one SQL text in both selection modes. Only `raw->'sponsors'->0` and
 * `raw->'cosponsors'` are read from a bill's raw payload, never the whole of it, and `text_url` is
 * never selected.
 */
import {
  billActions,
  bills,
  billVersions,
  type Chamber,
  type DatabaseExecutor,
  type GovernmentLevel,
  legislativeSessions,
  legislators,
  notRemoved,
  type SummaryGenerator,
  sponsorships,
  summaries,
  votes,
} from '@just-us/db';
import { and, asc, desc, eq, inArray, isNotNull, isNull, sql } from 'drizzle-orm';
import { anyOf, anyText } from './any-of.js';
import { OFFICIAL_SUMMARY_GENERATORS } from './official-summary-candidates.js';
import type { PageSelection } from './page-selection.js';

/** B1: one row per bill, with the federal sponsor's raw value and our matching legislator. */
export interface BillRootRow {
  readonly id: string;
  readonly slug: string;
  readonly level: GovernmentLevel;
  readonly sessionIdentifier: string;
  readonly sessionName: string;
  readonly billType: string;
  readonly number: number;
  readonly identifier: string;
  readonly chamber: Chamber;
  readonly title: string;
  readonly officialTitle: string | null;
  readonly introducedOn: string | null;
  readonly latestActionOn: string | null;
  readonly latestActionText: string | null;
  readonly sourceUrl: string | null;
  /**
   * bills.detail_fetched_at is not null. False for a bill discovered from a listing whose detail has
   * not been fetched yet (normal between budgeted runs): its raw is the listing, with no sponsors.
   */
  readonly detailFetched: boolean;
  /** Federal only: raw->'sponsors'->0, unparsed. */
  readonly rawSponsor: unknown;
  /** Federal only: raw->'cosponsors', unparsed (null when absent). */
  readonly rawCosponsors: unknown;
  readonly federalSponsorSlug: string | null;
}

/** B2. */
export interface BillActionRow {
  readonly billId: string;
  readonly sequence: number;
  readonly actedOn: string;
  readonly actedAt: Date | null;
  readonly chamber: Chamber | null;
  readonly description: string;
  readonly classification: readonly string[];
}

/** B3. */
export interface BillVersionRow {
  readonly billId: string;
  readonly sourceKey: string;
  readonly sequence: number;
  readonly name: string;
  readonly publishedOn: string | null;
  /** Unparsed jsonb. */
  readonly links: unknown;
}

/** B4: a current official summary on a live version. */
export interface BillSummaryRow {
  readonly billId: string;
  readonly generator: SummaryGenerator;
  readonly model: string | null;
  readonly promptVersion: string | null;
  readonly isCurrent: boolean;
  readonly headline: string;
  readonly bodyMarkdown: string;
  readonly generatedAt: Date;
  /** crs rows only: structured, unparsed. */
  readonly crsStructured: unknown;
  readonly versionSourceKey: string;
  readonly versionName: string;
  readonly versionSequence: number;
}

/** B5. */
export interface BillSponsorshipRow {
  readonly billId: string;
  readonly role: string;
  readonly isPrimary: boolean;
  readonly chamber: Chamber | null;
  readonly sponsorName: string;
  readonly sponsoredOn: string | null;
  readonly withdrawnOn: string | null;
  readonly isOriginalCosponsor: boolean | null;
  readonly sourceKey: string;
  readonly legislatorSlug: string | null;
  readonly legislatorDisplayName: string | null;
  readonly legislatorFamilyName: string | null;
  readonly legislatorParty: string | null;
}

/** B6. */
export interface BillRollCallRow {
  readonly billId: string;
  readonly level: GovernmentLevel;
  readonly chamber: Chamber;
  readonly sessionIdentifier: string;
  readonly congressSession: number | null;
  readonly rollCallNumber: number | null;
  readonly sourceId: string;
  readonly votedOn: string;
  readonly votedAt: Date | null;
  readonly question: string;
  readonly amendmentNumber: string | null;
  readonly description: string | null;
  readonly result: string;
  readonly passed: boolean | null;
  readonly yesCount: number;
  readonly noCount: number;
  readonly presentCount: number;
  readonly notVotingCount: number;
}

/** Everything the bill assembler needs. */
export interface BillPageRows {
  readonly bills: readonly BillRootRow[];
  readonly actions: readonly BillActionRow[];
  readonly versions: readonly BillVersionRow[];
  readonly summaries: readonly BillSummaryRow[];
  readonly sponsorships: readonly BillSponsorshipRow[];
  readonly rollCalls: readonly BillRollCallRow[];
}

/** B1. */
export async function queryBillRoots(
  executor: DatabaseExecutor,
  selection: PageSelection<string>,
): Promise<readonly BillRootRow[]> {
  const rawSponsor = sql`${bills.raw} -> 'sponsors' -> 0`;
  return executor
    .select({
      id: bills.id,
      slug: bills.slug,
      level: bills.level,
      sessionIdentifier: legislativeSessions.identifier,
      sessionName: legislativeSessions.name,
      billType: bills.billType,
      number: bills.number,
      identifier: bills.identifier,
      chamber: bills.chamber,
      title: bills.title,
      officialTitle: bills.officialTitle,
      introducedOn: bills.introducedOn,
      latestActionOn: bills.latestActionOn,
      latestActionText: bills.latestActionText,
      sourceUrl: bills.sourceUrl,
      detailFetched: sql<boolean>`${bills.detailFetchedAt} is not null`,
      rawSponsor: sql<unknown>`case when ${bills.level} = 'federal' then ${rawSponsor} end`,
      rawCosponsors: sql<unknown>`case when ${bills.level} = 'federal' then ${bills.raw} -> 'cosponsors' end`,
      federalSponsorSlug: legislators.slug,
    })
    .from(bills)
    .innerJoin(legislativeSessions, eq(legislativeSessions.id, bills.sessionId))
    .leftJoin(
      legislators,
      and(
        eq(bills.level, 'federal'),
        eq(legislators.source, 'congress_gov'),
        eq(legislators.sourceId, sql`${rawSponsor} ->> 'bioguideId'`),
      ),
    )
    .where(selection.kind === 'all' ? undefined : anyText(bills.slug, selection.keys))
    .orderBy(
      asc(bills.level),
      asc(legislativeSessions.identifier),
      asc(bills.billType),
      asc(bills.number),
      asc(bills.slug),
    );
}

/** B2. */
export async function queryBillActions(
  executor: DatabaseExecutor,
  billIds: readonly string[],
): Promise<readonly BillActionRow[]> {
  return executor
    .select({
      billId: billActions.billId,
      sequence: billActions.sequence,
      actedOn: billActions.actedOn,
      actedAt: billActions.actedAt,
      chamber: billActions.chamber,
      description: billActions.description,
      classification: billActions.classification,
    })
    .from(billActions)
    .where(and(anyOf(billActions.billId, billIds), notRemoved(billActions)))
    .orderBy(asc(billActions.billId), asc(billActions.sequence), asc(billActions.sourceKey));
}

/** B3. */
export async function queryBillVersions(
  executor: DatabaseExecutor,
  billIds: readonly string[],
): Promise<readonly BillVersionRow[]> {
  return executor
    .select({
      billId: billVersions.billId,
      sourceKey: billVersions.sourceKey,
      sequence: billVersions.sequence,
      name: billVersions.name,
      publishedOn: billVersions.publishedOn,
      links: sql<unknown>`${billVersions.links}`,
    })
    .from(billVersions)
    .where(and(anyOf(billVersions.billId, billIds), notRemoved(billVersions)))
    .orderBy(asc(billVersions.billId), asc(billVersions.sequence), asc(billVersions.sourceKey));
}

/**
 * B4: the official-summary filter, the first of M2-07's two guards: current, no model, no prompt
 * version, an official generator, on a live version. The assembler orders the candidates.
 */
export async function queryBillSummaries(
  executor: DatabaseExecutor,
  billIds: readonly string[],
): Promise<readonly BillSummaryRow[]> {
  return executor
    .select({
      billId: billVersions.billId,
      generator: summaries.generator,
      model: summaries.model,
      promptVersion: summaries.promptVersion,
      isCurrent: summaries.isCurrent,
      headline: summaries.headline,
      bodyMarkdown: summaries.bodyMarkdown,
      generatedAt: summaries.generatedAt,
      crsStructured: sql<unknown>`case when ${summaries.generator} = 'crs' then ${summaries.structured} end`,
      versionSourceKey: billVersions.sourceKey,
      versionName: billVersions.name,
      versionSequence: billVersions.sequence,
    })
    .from(billVersions)
    .innerJoin(summaries, eq(summaries.billVersionId, billVersions.id))
    .where(
      and(
        anyOf(billVersions.billId, billIds),
        notRemoved(billVersions),
        isNotNull(summaries.billVersionId),
        // Bare column, not `= $n`: the partial index summaries_current_bv_idx is on `is_current`.
        sql`${summaries.isCurrent}`,
        isNull(summaries.model),
        isNull(summaries.promptVersion),
        inArray(summaries.generator, [...OFFICIAL_SUMMARY_GENERATORS]),
      ),
    )
    .orderBy(asc(billVersions.billId), asc(billVersions.sequence), asc(billVersions.sourceKey));
}

/** B5: live sponsorships, withdrawn included, with the resolved legislator. */
export async function queryBillSponsorships(
  executor: DatabaseExecutor,
  billIds: readonly string[],
): Promise<readonly BillSponsorshipRow[]> {
  return executor
    .select({
      billId: sponsorships.billId,
      role: sponsorships.role,
      isPrimary: sponsorships.isPrimary,
      chamber: sponsorships.chamber,
      sponsorName: sponsorships.sponsorName,
      sponsoredOn: sponsorships.sponsoredOn,
      withdrawnOn: sponsorships.withdrawnOn,
      isOriginalCosponsor: sponsorships.isOriginalCosponsor,
      sourceKey: sponsorships.sourceKey,
      legislatorSlug: legislators.slug,
      legislatorDisplayName: legislators.displayName,
      legislatorFamilyName: legislators.familyName,
      legislatorParty: legislators.party,
    })
    .from(sponsorships)
    .leftJoin(legislators, eq(legislators.id, sponsorships.legislatorId))
    .where(and(anyOf(sponsorships.billId, billIds), notRemoved(sponsorships)))
    .orderBy(asc(sponsorships.billId), asc(sponsorships.sourceKey));
}

/** B6: live roll calls on the bills, newest first. */
export async function queryBillRollCalls(
  executor: DatabaseExecutor,
  billIds: readonly string[],
): Promise<readonly BillRollCallRow[]> {
  return executor
    .select({
      // votes.bill_id is filtered by the ids below, so it is never null here.
      billId: sql<string>`${votes.billId}`,
      level: votes.level,
      chamber: votes.chamber,
      sessionIdentifier: legislativeSessions.identifier,
      congressSession: votes.congressSession,
      rollCallNumber: votes.rollCallNumber,
      sourceId: votes.sourceId,
      votedOn: votes.votedOn,
      votedAt: votes.votedAt,
      question: votes.question,
      amendmentNumber: votes.amendmentNumber,
      description: votes.description,
      result: votes.result,
      passed: votes.passed,
      yesCount: votes.yesCount,
      noCount: votes.noCount,
      presentCount: votes.presentCount,
      notVotingCount: votes.notVotingCount,
    })
    .from(votes)
    .innerJoin(legislativeSessions, eq(legislativeSessions.id, votes.sessionId))
    .where(and(anyOf(votes.billId, billIds), notRemoved(votes)))
    .orderBy(
      asc(votes.billId),
      desc(votes.votedOn),
      sql`${votes.votedAt} desc nulls last`,
      sql`${votes.rollCallNumber} desc nulls last`,
      asc(votes.sourceId),
    );
}

/** B1–B6 for the selected bills: six statements whatever the number of bills. */
export async function queryBillPageRows(
  executor: DatabaseExecutor,
  selection: PageSelection<string>,
): Promise<BillPageRows> {
  const roots = await queryBillRoots(executor, selection);
  const ids = roots.map((root) => root.id);
  // Sequential on purpose: inside readSitePages all statements share one transaction's connection.
  const actionRows = await queryBillActions(executor, ids);
  const versionRows = await queryBillVersions(executor, ids);
  const summaryRows = await queryBillSummaries(executor, ids);
  const sponsorshipRows = await queryBillSponsorships(executor, ids);
  const rollCallRows = await queryBillRollCalls(executor, ids);
  return {
    bills: roots,
    actions: actionRows,
    versions: versionRows,
    summaries: summaryRows,
    sponsorships: sponsorshipRows,
    rollCalls: rollCallRows,
  };
}
