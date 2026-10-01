/**
 * Row and draft shapes the federal mappers produce and the loaders write: `@just-us/db` insert
 * shapes without surrogate ids, parent ids, or columns owned by later stages. Every field is
 * required (null where unknown) so each one can be listed in a loader's `managedColumns`.
 */
import type {
  BillVersionLink,
  Chamber,
  SourceKeyFields,
  VoteDocument,
  VoteOption,
} from '@just-us/db';
import type { BillTypeCode } from '../bill-types.js';

/** A federal legislator. The slug is resolved by the loader (sticky). */
export interface LegislatorRow extends SourceKeyFields {
  readonly level: 'federal';
  readonly displayName: string;
  readonly givenName: string | null;
  readonly familyName: string | null;
  readonly party: string | null;
  readonly imageUrl: string | null;
  readonly websiteUrl: string | null;
  readonly isActive: boolean;
  readonly sourceUrl: string;
  readonly sourceUpdatedAt: Date;
  readonly raw: unknown;
}

/** One congress of service; `districtCode` ('IN-CD-04' | 'IN-US-SEN') resolves to `districts.id` in the loader. */
export interface TermDraft {
  readonly chamber: Chamber;
  readonly party: string | null;
  readonly startOn: string;
  readonly endOn: string | null;
  readonly sourceRef: string;
  readonly districtCode: string;
}

/** A tracked federal legislator, as the bills step needs it. */
export interface TrackedMember {
  readonly legislatorId: string;
  readonly bioguideId: string;
  readonly displayName: string;
}

/** The identity columns every federal bill row carries. */
export interface BillIdentityRow extends SourceKeyFields {
  readonly level: 'federal';
  readonly sessionId: string;
  readonly chamber: Chamber;
  readonly billType: BillTypeCode;
  readonly number: number;
  readonly identifier: string;
  readonly slug: string;
}

/** What a member-legislation listing knows about a bill. `detail_fetched_at` stays null. */
export interface PartialBillRow extends BillIdentityRow {
  readonly title: string;
  readonly policyArea: string | null;
  readonly introducedOn: string | null;
  readonly latestActionOn: string | null;
  readonly latestActionText: string | null;
  readonly sourceUrl: string;
  readonly raw: unknown;
}

/** A bill referenced only by a vote: its display identifier as a placeholder title, inserted if absent. */
export interface VoteLinkedBillRow extends BillIdentityRow {
  readonly title: string;
  readonly officialTitle: string | null;
  readonly sourceUrl: string;
}

/** What the bill detail knows. */
export interface HydratedBillRow extends PartialBillRow {
  readonly detailFetchedAt: Date;
  readonly sourceUpdatedAt: Date;
}

/** One Indiana sponsorship of a bill (the loader adds `billId`). */
export interface SponsorshipDraft {
  readonly legislatorId: string | null;
  readonly sponsorName: string;
  readonly role: 'sponsor' | 'cosponsor';
  readonly isPrimary: boolean;
  readonly chamber: Chamber | null;
  readonly sponsoredOn: string | null;
  readonly withdrawnOn: string | null;
  readonly isOriginalCosponsor: boolean | null;
  readonly sourceKey: string;
}

/** One bill action (the loader adds `billId`). */
export interface BillActionDraft {
  readonly sequence: number;
  readonly actedOn: string;
  readonly actedAt: Date | null;
  readonly chamber: Chamber | null;
  readonly description: string;
  readonly classification: readonly string[];
  readonly sourceKey: string;
  readonly raw: unknown;
}

/**
 * One text version (the loader adds `billId`). `text_content`, `text_sha256` and `text_fetched_at`
 * belong to M3's text fetcher and are never written here (reset only when `text_url` changes).
 */
export interface BillVersionDraft {
  readonly sequence: number;
  readonly sourceKey: string;
  readonly name: string;
  readonly publishedOn: string | null;
  readonly links: readonly BillVersionLink[];
  readonly textUrl: string | null;
}

/** A roll-call vote row. `significance*` and `motion_kind` belong to later stages. */
export interface VoteRow extends SourceKeyFields {
  readonly level: 'federal';
  readonly chamber: Chamber;
  readonly sessionId: string;
  readonly rollCallNumber: number;
  readonly congressSession: number;
  readonly votedOn: string;
  readonly votedAt: Date | null;
  readonly question: string;
  readonly description: string | null;
  readonly result: string;
  readonly passed: boolean | null;
  readonly majorityRequirement: string | null;
  readonly yesCount: number;
  readonly noCount: number;
  readonly presentCount: number;
  readonly notVotingCount: number;
  readonly documentType: string | null;
  readonly documentNumber: string | null;
  readonly documents: readonly VoteDocument[];
  readonly amendmentNumber: string | null;
  readonly sourceUrl: string | null;
  readonly sourceUpdatedAt: Date | null;
  readonly contentSha256: string | null;
  readonly raw: unknown;
}

/** One Indiana voter's position (the loader adds `voteId`). */
export interface VotePositionDraft {
  readonly legislatorId: string | null;
  readonly voterKey: string;
  readonly voterName: string;
  readonly option: VoteOption;
  readonly rawOption: string;
  readonly party: string | null;
}
