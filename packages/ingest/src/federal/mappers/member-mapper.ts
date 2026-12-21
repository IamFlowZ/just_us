/** Member detail → legislator row, bioguide identifier and one term per congress. Pure. */

import type { Chamber } from '@just-us/db';
import { SourceDataError } from '../../common/errors.js';
import { checkOptionalUrl, type RejectedUrl } from '../../common/rejected-url.js';
import { congressTermSourceRef, termEndDate, termStartDate } from '../calendar.js';
import type {
  MemberDetail,
  MemberTerm,
  PartyHistoryEntry,
} from '../congress-gov/schemas/members.js';
import { normalizePartyName } from '../party.js';
import { slugifyPersonName } from '../slug.js';
import type { LegislatorRow, TermDraft } from './records.js';

/** Congress.gov's chamber names → `chamber`. */
export const MEMBER_TERM_CHAMBERS = {
  'House of Representatives': 'house',
  Senate: 'senate',
} as const satisfies Readonly<Record<string, Chamber>>;

/** The public API URL recorded as a legislator's `source_url`. */
const MEMBER_SOURCE_URL_BASE = 'https://api.congress.gov/v3/member/';
const DISTRICT_CODE_MINIMUM_DIGITS = 2;

/** What one member detail maps to. */
export interface MappedMember {
  readonly bioguideId: string;
  /** The congress the terms belong to (their district cycle and `source_ref`). */
  readonly congress: number;
  readonly legislator: LegislatorRow;
  /** `slugifyPersonName(directOrderName)`: 'jim-banks', 'andre-carson'. */
  readonly slugCandidate: string;
  readonly identifiers: readonly { readonly scheme: 'bioguide'; readonly value: string }[];
  /** Only the target congress's entries for the tracked state. */
  readonly terms: readonly TermDraft[];
  /** M2-18 U2. Source URLs refused (the field was nulled). */
  readonly rejectedUrls: readonly RejectedUrl[];
}

function isKnownChamber(value: string): value is keyof typeof MEMBER_TERM_CHAMBERS {
  return Object.hasOwn(MEMBER_TERM_CHAMBERS, value);
}

/** The party entry in force in `year` (the latest that started by then), else the latest overall. */
function partyInYear(
  history: readonly PartyHistoryEntry[],
  year: number,
): PartyHistoryEntry | undefined {
  const covering = history.filter(
    (entry) =>
      entry.startYear <= year &&
      (entry.endYear === null || entry.endYear === undefined || entry.endYear >= year),
  );
  const pool = covering.length > 0 ? covering : history;
  return pool.toSorted((left, right) => right.startYear - left.startYear)[0];
}

/** The current party: an open-ended entry if any, else the latest. */
function currentParty(history: readonly PartyHistoryEntry[]): PartyHistoryEntry | undefined {
  const open = history.filter((entry) => entry.endYear === null || entry.endYear === undefined);
  return (open.length > 0 ? open : history).toSorted(
    (left, right) => right.startYear - left.startYear,
  )[0];
}

function districtCodeFor(
  term: MemberTerm,
  chamber: Chamber,
  bioguideId: string,
  stateCode: string,
): string {
  if (chamber === 'senate') {
    return `${stateCode}-US-SEN`;
  }
  const district = term.district;
  if (district === null || district === undefined || district < 1) {
    throw new SourceDataError({
      source: 'congress.gov',
      entity: 'member',
      key: bioguideId,
      problem: `House term in the ${term.congress} congress has district ${String(district)} (expected 1 or more)`,
    });
  }
  return `${stateCode}-CD-${String(district).padStart(DISTRICT_CODE_MINIMUM_DIGITS, '0')}`;
}

/**
 * Maps a member detail for one congress and state. The terms are that congress's entries for the
 * state: start_on = Jan 3 of `startYear`, end_on = null for the current member's latest entry (else
 * Jan 2 of `endYear`), source_ref 'congress:119'. `SourceDataError` when there is no such entry, a
 * House entry has no real district, or the chamber is unknown.
 */
export function mapMember(
  detail: MemberDetail,
  context: { readonly congress: number; readonly stateCode: string },
): MappedMember {
  const { bioguideId } = detail;
  const entries = detail.terms
    .filter((term) => term.congress === context.congress && term.stateCode === context.stateCode)
    .toSorted((left, right) => left.startYear - right.startYear);
  if (entries.length === 0) {
    throw new SourceDataError({
      source: 'congress.gov',
      entity: 'member',
      key: bioguideId,
      problem: `no ${context.stateCode} term in the ${context.congress} congress`,
    });
  }
  // Only the member's most recent term can be open: earlier congresses ended even for a current member.
  const latestCongress = Math.max(...detail.terms.map((term) => term.congress));
  const latestStartYear = Math.max(...entries.map((term) => term.startYear));
  const drafts = entries.map((term): TermDraft => {
    if (!isKnownChamber(term.chamber)) {
      throw new SourceDataError({
        source: 'congress.gov',
        entity: 'member',
        key: bioguideId,
        problem: `unknown chamber "${term.chamber}" in the ${term.congress} congress`,
      });
    }
    const chamber = MEMBER_TERM_CHAMBERS[term.chamber];
    return {
      chamber,
      party: normalizePartyName(partyInYear(detail.partyHistory, term.startYear)?.partyName),
      startOn: termStartDate(term.startYear),
      endOn: termEndDate({
        endYear: term.endYear,
        isCurrentMember:
          detail.currentMember &&
          term.congress === latestCongress &&
          term.startYear === latestStartYear,
      }),
      sourceRef: congressTermSourceRef(context.congress),
      districtCode: districtCodeFor(term, chamber, bioguideId, context.stateCode),
    };
  });
  // Two entries for the same seat and start are one term (the natural key of `terms`).
  const terms = drafts.filter(
    (draft, index) =>
      drafts.findIndex(
        (other) => other.districtCode === draft.districtCode && other.startOn === draft.startOn,
      ) === index,
  );
  const imageUrl = checkOptionalUrl('legislator.image_url', detail.depiction?.imageUrl);
  const websiteUrl = checkOptionalUrl('legislator.website_url', detail.officialWebsiteUrl);
  return {
    bioguideId,
    congress: context.congress,
    rejectedUrls: [...imageUrl.rejected, ...websiteUrl.rejected],
    slugCandidate: slugifyPersonName(detail.directOrderName),
    identifiers: [{ scheme: 'bioguide', value: bioguideId }],
    terms,
    legislator: {
      level: 'federal',
      source: 'congress_gov',
      sourceId: bioguideId,
      displayName: detail.directOrderName,
      givenName: detail.firstName ?? null,
      familyName: detail.lastName ?? null,
      party: normalizePartyName(currentParty(detail.partyHistory)?.partyName),
      imageUrl: imageUrl.url,
      websiteUrl: websiteUrl.url,
      isActive: detail.currentMember,
      sourceUrl: `${MEMBER_SOURCE_URL_BASE}${bioguideId}`,
      sourceUpdatedAt: new Date(detail.updateDate),
      raw: detail,
    },
  };
}
