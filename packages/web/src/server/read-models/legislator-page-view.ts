/** The legislator page's read model: M2-06 §4.2 plus route keys (M2-05 §3.2). */
import type { Chamber, GovernmentLevel, VoteOption } from '@just-us/db';
import type { BillReference, BillRouteKey, VoteRouteKey } from './route-keys.js';
import type { SponsorshipRole } from './sponsorship-roles.js';
import type { IsoDate } from './view-primitives.js';

export interface LegislatorPageView {
  /** The route key. */
  readonly slug: string;
  readonly displayName: string;
  /** legislators.family_name, for name order on the index (M2-15). Null when the source gave none. */
  readonly familyName: string | null;
  readonly level: GovernmentLevel;
  /** legislators.party */
  readonly party: string | null;
  /** As stored. */
  readonly websiteUrl: string | null;
  /** Live terms, start_on desc; may be empty. */
  readonly terms: readonly LegislatorTermView[];
  /** One entry per role with at least one live, non-withdrawn row, in SPONSORSHIP_ROLES order. */
  readonly sponsorships: readonly SponsorshipRoleView[];
  /** Live positions on live votes. */
  readonly voteTotal: number;
  /** At most limits.recentVotes, newest first. */
  readonly recentVotes: readonly RecentVoteView[];
}

export interface LegislatorTermView {
  readonly chamber: Chamber;
  readonly party: string | null;
  readonly startOn: IsoDate;
  /** Inclusive; null = open. */
  readonly endOn: IsoDate | null;
  readonly district: {
    readonly code: string;
    readonly name: string;
    readonly number: number | null;
  };
}

export interface SponsorshipRoleView {
  readonly role: SponsorshipRole;
  /** Live, not withdrawn, all sessions. */
  readonly total: number;
  /** At most limits.sponsorshipsPerRole. */
  readonly recent: readonly SponsoredBillView[];
}

export const ACTIVITY_BASES = { sponsored: 'sponsored', introduced: 'introduced' } as const;
export type ActivityBasis = (typeof ACTIVITY_BASES)[keyof typeof ACTIVITY_BASES];

export interface SponsoredBillView {
  readonly billRouteKey: BillRouteKey;
  readonly billSlug: string;
  readonly billIdentifier: string;
  readonly billTitle: string;
  readonly sessionName: string;
  /** sponsored_on, else introduced_on. */
  readonly activityOn: IsoDate | null;
  /** Null exactly when activityOn is null. */
  readonly activityBasis: ActivityBasis | null;
}

export interface RecentVoteView {
  readonly voteRouteKey: VoteRouteKey;
  readonly votedOn: IsoDate;
  readonly chamber: Chamber;
  readonly question: string;
  /** Untruncated. */
  readonly description: string | null;
  readonly result: string;
  readonly passed: boolean | null;
  readonly option: VoteOption;
  readonly rawOption: string;
  readonly bill: BillReference | null;
}
