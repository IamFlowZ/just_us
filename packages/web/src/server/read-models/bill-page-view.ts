/** The bill page's read model: M2-07 §3.1 with the M2-05 §3.3 changes. */
import type { Chamber, SummaryGenerator } from '@just-us/db';
import type { BillRouteKey, VoteRouteKey } from './route-keys.js';
import type { SponsorshipRole } from './sponsorship-roles.js';
import type { IsoDate, IsoInstant } from './view-primitives.js';

export interface BillPageView {
  readonly routeKey: BillRouteKey;
  readonly slug: string;
  readonly identifier: string;
  readonly chamberOfOrigin: Chamber;
  readonly sessionName: string;
  readonly title: string;
  readonly officialTitle: string | null;
  readonly introducedOn: IsoDate | null;
  readonly latestAction: { readonly actedOn: IsoDate; readonly description: string } | null;
  /** bills.source_url */
  readonly officialPageUrl: string | null;
  /**
   * True while the bill is known only from a listing (bills.detail_fetched_at is null): sponsor,
   * cosponsor count and child sets are not loaded yet, so the page must not read their absence as
   * "none". A typed state, normal between budgeted ingest runs.
   */
  readonly detailPending: boolean;
  /** Federal with detail fetched; raw.sponsors[0]. Null for Indiana and while detailPending. */
  readonly federalSponsor: FederalSponsorView | null;
  /** Federal with detail fetched: raw.cosponsors.count, 0 when absent. Null for Indiana and while detailPending. */
  readonly federalCosponsorCount: number | null;
  /** Live; withdrawn included. */
  readonly sponsorships: readonly BillSponsorshipView[];
  /** Live; sequence order (the page model reorders). */
  readonly actions: readonly BillActionView[];
  /** Live; sequence order. */
  readonly versions: readonly BillVersionView[];
  /** Live votes on this bill, newest first. */
  readonly rollCalls: readonly BillRollCallView[];
  /** Ordered best-first by compareOfficialSummaryCandidates; [0] is the current official summary when one exists. */
  readonly officialSummaryCandidates: readonly OfficialSummaryCandidate[];
}

export interface FederalSponsorView {
  readonly bioguideId: string;
  readonly firstName: string;
  readonly middleName: string | null;
  readonly lastName: string;
  readonly partyCode: string;
  readonly stateCode: string;
  readonly district: number | null;
  /** bills.chamber === 'house': a member introduces bills in their own chamber, so no name parsing. */
  readonly isHouseMember: boolean;
  /** Ours when legislators(source congress_gov, source_id = bioguideId) exists. */
  readonly legislatorSlug: string | null;
}

export interface BillSponsorshipView {
  readonly role: SponsorshipRole;
  readonly isPrimary: boolean;
  readonly chamber: Chamber | null;
  readonly sponsorName: string;
  readonly sponsoredOn: IsoDate | null;
  readonly withdrawnOn: IsoDate | null;
  readonly isOriginalCosponsor: boolean | null;
  /** Null when legislator_id is null (unresolved). */
  readonly legislator: {
    readonly slug: string;
    readonly displayName: string;
    readonly familyName: string | null;
    readonly party: string | null;
  } | null;
}

export interface BillActionView {
  readonly sequence: number;
  readonly actedOn: IsoDate;
  readonly actedAt: IsoInstant | null;
  readonly chamber: Chamber | null;
  readonly description: string;
  readonly classification: readonly string[];
}

export interface BillVersionLinkView {
  readonly mediaType: string;
  readonly url: string;
}

export interface BillVersionView {
  readonly sourceKey: string;
  readonly sequence: number;
  readonly name: string;
  readonly publishedOn: IsoDate | null;
  /** Never text_url (M2-07 §0.4). */
  readonly links: readonly BillVersionLinkView[];
}

export interface BillRollCallView {
  readonly voteRouteKey: VoteRouteKey;
  readonly votedOn: IsoDate;
  readonly votedAt: IsoInstant | null;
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

export interface OfficialSummaryCandidate {
  /** Full enum: the page guard re-checks provenance (M2-07 §4.4). */
  readonly generator: SummaryGenerator;
  readonly model: string | null;
  readonly promptVersion: string | null;
  readonly isCurrent: boolean;
  readonly headline: string;
  readonly bodyMarkdown: string;
  readonly versionSourceKey: string;
  readonly versionName: string;
  readonly versionSequence: number;
  /** structured.actionDate, crs rows only, zod-parsed. */
  readonly crsActionDate: IsoDate | null;
  readonly generatedAt: IsoInstant;
}
