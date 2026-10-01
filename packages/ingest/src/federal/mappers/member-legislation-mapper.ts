/**
 * Discovery: the tracked members' sponsored/cosponsored lists → partial bill rows with their
 * tracked-state sponsorships. Pure.
 */
import type { SkipReason } from '../../common/item-results.js';
import {
  type BillKey,
  billDisplayIdentifier,
  billKeyFromParts,
  billSourceId,
  billWebUrl,
} from '../bill-types.js';
import { compareCodeUnits } from '../compare.js';
import type { MemberLegislationRelation } from '../congress-gov/congress-gov-urls.js';
import type { BillCosponsor } from '../congress-gov/schemas/bills.js';
import type { MemberLegislationItem } from '../congress-gov/schemas/member-legislation.js';
import { billIdentityRow } from './bill-identity.js';
import type {
  PartialBillRow,
  SponsorshipDraft,
  TrackedMember,
  VoteLinkedBillRow,
} from './records.js';
import { sponsorshipSourceKey } from './sponsorship-keys.js';

/** What a listing is. Unknown kinds are classified, never thrown. */
export type ListingClassification =
  | { readonly kind: 'bill'; readonly key: BillKey }
  /** Filtered silently: the lists span whole careers. */
  | { readonly kind: 'other-congress' }
  /** amendmentNumber, an /AMDT$/ type, or an /amendment/ URL: skipped and counted. */
  | { readonly kind: 'amendment' }
  /** Anything else: skipped, counted and logged. */
  | { readonly kind: 'unknown'; readonly detail: string };

const AMENDMENT_TYPE = /AMDT$/i;
const AMENDMENT_URL = /\/amendment\//i;

/** Classifies one listing for `congress`. */
export function classifyListing(
  item: MemberLegislationItem,
  congress: number,
): ListingClassification {
  if (item.congress !== congress) {
    return { kind: 'other-congress' };
  }
  const type = item.type ?? null;
  if (
    (item.amendmentNumber !== null && item.amendmentNumber !== undefined) ||
    (type !== null && AMENDMENT_TYPE.test(type)) ||
    AMENDMENT_URL.test(item.url ?? '')
  ) {
    return { kind: 'amendment' };
  }
  const number = item.number ?? null;
  if (type === null || number === null) {
    return { kind: 'unknown', detail: `type ${String(type)}, number ${String(number)}` };
  }
  const key = billKeyFromParts(congress, type, number);
  return key === undefined
    ? { kind: 'unknown', detail: `type ${type}, number ${number}` }
    : { kind: 'bill', key };
}

/** One tracked member's list. */
export interface MemberLegislationList {
  readonly member: TrackedMember;
  readonly relation: MemberLegislationRelation;
  readonly items: readonly MemberLegislationItem[];
}

/** One tracked member's role on a discovered bill. */
export interface DiscoveredPair {
  readonly member: TrackedMember;
  readonly role: 'sponsor' | 'cosponsor';
}

/** A bill found in one or more tracked members' lists. */
export interface DiscoveredBill {
  readonly key: BillKey;
  /** The sponsored-list item if any, else the first cosponsored item by bioguide order. */
  readonly listing: MemberLegislationItem;
  /** Whether `listing` came from a sponsored list (only then is its `introducedDate` the bill's). */
  readonly listingRelation: MemberLegislationRelation;
  readonly pairs: readonly DiscoveredPair[];
}

/** A listing that is not a bill of the congress. */
export interface SkippedListing {
  readonly bioguideId: string;
  readonly reason: Extract<SkipReason, 'amendment' | 'unknown-legislation'>;
  readonly detail: string;
}

/** Every discovered bill (sorted by source id) and every skipped listing. */
export interface DiscoveryResult {
  readonly bills: readonly DiscoveredBill[];
  readonly skipped: readonly SkippedListing[];
}

const RELATION_ROLES = {
  sponsored: 'sponsor',
  cosponsored: 'cosponsor',
} as const satisfies Readonly<Record<MemberLegislationRelation, DiscoveredPair['role']>>;

function listingPreference(relation: MemberLegislationRelation, bioguideId: string): string {
  // Sponsored listings win; among the same relation, the lowest bioguide id (deterministic).
  return `${relation === 'sponsored' ? '0' : '1'}:${bioguideId}`;
}

/**
 * Groups all 2 × N lists: a bill in two members' lists yields one DiscoveredBill with two pairs.
 * Other-congress items are dropped; amendment and unknown items are returned as skipped.
 */
export function groupDiscoveredBills(
  lists: readonly MemberLegislationList[],
  congress: number,
): DiscoveryResult {
  const byKey = new Map<
    string,
    {
      key: BillKey;
      listing: MemberLegislationItem;
      listingRelation: MemberLegislationRelation;
      preference: string;
      pairs: DiscoveredPair[];
    }
  >();
  const skipped: SkippedListing[] = [];
  const orderedLists = lists.toSorted((left, right) =>
    compareCodeUnits(
      listingPreference(left.relation, left.member.bioguideId),
      listingPreference(right.relation, right.member.bioguideId),
    ),
  );
  for (const list of orderedLists) {
    const role = RELATION_ROLES[list.relation];
    const preference = listingPreference(list.relation, list.member.bioguideId);
    for (const item of list.items) {
      const classification = classifyListing(item, congress);
      switch (classification.kind) {
        case 'other-congress':
          break;
        case 'amendment':
          skipped.push({
            bioguideId: list.member.bioguideId,
            reason: 'amendment',
            detail: `amendment ${item.amendmentNumber ?? item.number ?? '?'}`,
          });
          break;
        case 'unknown':
          skipped.push({
            bioguideId: list.member.bioguideId,
            reason: 'unknown-legislation',
            detail: classification.detail,
          });
          break;
        case 'bill': {
          const sourceId = billSourceId(classification.key);
          const existing = byKey.get(sourceId);
          if (existing === undefined) {
            byKey.set(sourceId, {
              key: classification.key,
              listing: item,
              listingRelation: list.relation,
              preference,
              pairs: [{ member: list.member, role }],
            });
          } else if (
            !existing.pairs.some(
              (pair) => pair.role === role && pair.member.bioguideId === list.member.bioguideId,
            )
          ) {
            existing.pairs.push({ member: list.member, role });
          }
          break;
        }
      }
    }
  }
  const bills = [...byKey.entries()]
    .toSorted(([left], [right]) => compareCodeUnits(left, right))
    .map(([, entry]) => ({
      key: entry.key,
      listing: entry.listing,
      listingRelation: entry.listingRelation,
      pairs: entry.pairs.toSorted((left, right) =>
        compareCodeUnits(
          `${left.role}:${left.member.bioguideId}`,
          `${right.role}:${right.member.bioguideId}`,
        ),
      ),
    }));
  return { bills, skipped };
}

/** A tracked member's cosponsorship as `/cosponsors` reports it. */
export interface CosponsorDetail {
  readonly sponsoredOn: string;
  readonly withdrawnOn: string | null;
  readonly isOriginalCosponsor: boolean;
}

/**
 * Tracked-state cosponsors of one bill by bioguide id. A bioguide listed twice keeps its active
 * entry (no withdrawal date), else its latest.
 */
export function trackedCosponsorDetails(
  cosponsors: readonly BillCosponsor[],
  stateCode: string,
): ReadonlyMap<string, CosponsorDetail> {
  const details = new Map<string, CosponsorDetail>();
  for (const cosponsor of cosponsors) {
    if (cosponsor.state !== stateCode) {
      continue;
    }
    const candidate: CosponsorDetail = {
      sponsoredOn: cosponsor.sponsorshipDate,
      withdrawnOn: cosponsor.sponsorshipWithdrawnDate ?? null,
      isOriginalCosponsor: cosponsor.isOriginalCosponsor,
    };
    const existing = details.get(cosponsor.bioguideId);
    const replaces =
      existing === undefined ||
      (existing.withdrawnOn !== null && candidate.withdrawnOn === null) ||
      (existing.withdrawnOn !== null && candidate.sponsoredOn > existing.sponsoredOn);
    if (replaces) {
      details.set(cosponsor.bioguideId, candidate);
    }
  }
  return details;
}

/** A partial bill row and its tracked-state sponsorships. */
export interface PartialBillRecord {
  readonly bill: PartialBillRow;
  readonly sponsorships: readonly SponsorshipDraft[];
}

/**
 * bill: identity from the key; title = listing title (display identifier if blank); policy area and
 * latest action from the listing; `introduced_on` from a sponsored listing only (in a cosponsored
 * list `introducedDate` is the cosponsorship date); `source_url` = the congress.gov page; raw = the
 * listing. Sponsorships: sponsor → 'sponsor', primary, sponsored_on = introducedDate; cosponsor →
 * 'cosponsor' with the date, withdrawal and original flag from `/cosponsors` (fetched at discovery;
 * null if absent), keyed by that date as hydration keys it. `sponsor_name` = the member's display name.
 */
export function mapPartialBill(
  discovered: DiscoveredBill,
  context: {
    readonly sessionId: string;
    readonly cosponsorDetails: ReadonlyMap<string, CosponsorDetail>;
  },
): PartialBillRecord {
  const { key, listing } = discovered;
  const title = listing.title?.trim() ?? '';
  const introducedOn =
    discovered.listingRelation === 'sponsored' ? (listing.introducedDate ?? null) : null;
  const sponsorIntroducedOn = discovered.pairs.some((pair) => pair.role === 'sponsor')
    ? introducedOn
    : null;
  const sponsorships = discovered.pairs.map((pair): SponsorshipDraft => {
    const { bioguideId } = pair.member;
    if (pair.role === 'sponsor') {
      return {
        legislatorId: pair.member.legislatorId,
        sponsorName: pair.member.displayName,
        role: 'sponsor',
        isPrimary: true,
        chamber: null,
        sponsoredOn: sponsorIntroducedOn,
        withdrawnOn: null,
        isOriginalCosponsor: null,
        sourceKey: sponsorshipSourceKey({ role: 'sponsor', bioguideId }),
      };
    }
    const detail = context.cosponsorDetails.get(bioguideId);
    const sponsoredOn = detail?.sponsoredOn ?? null;
    return {
      legislatorId: pair.member.legislatorId,
      sponsorName: pair.member.displayName,
      role: 'cosponsor',
      isPrimary: false,
      chamber: null,
      sponsoredOn,
      withdrawnOn: detail?.withdrawnOn ?? null,
      isOriginalCosponsor: detail?.isOriginalCosponsor ?? null,
      sourceKey: sponsorshipSourceKey({ role: 'cosponsor', bioguideId, sponsoredOn }),
    };
  });
  return {
    bill: {
      ...billIdentityRow(key, context.sessionId),
      title: title === '' ? billDisplayIdentifier(key) : title,
      policyArea: listing.policyArea?.name ?? null,
      introducedOn,
      latestActionOn: listing.latestAction?.actionDate ?? null,
      latestActionText: listing.latestAction?.text ?? null,
      sourceUrl: billWebUrl(key),
      raw: listing,
    },
    sponsorships,
  };
}

/** A bill referenced only by a vote: title = 'H.R. 5103' until hydration. */
export function mapVoteLinkedPartialBill(
  key: BillKey,
  context: {
    readonly sessionId: string;
    readonly title?: string | undefined;
    readonly officialTitle?: string | null | undefined;
  },
): VoteLinkedBillRow {
  return {
    ...billIdentityRow(key, context.sessionId),
    title: context.title ?? billDisplayIdentifier(key),
    officialTitle: context.officialTitle ?? null,
    sourceUrl: billWebUrl(key),
  };
}
