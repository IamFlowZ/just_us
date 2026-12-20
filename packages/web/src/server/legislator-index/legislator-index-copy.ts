/**
 * The legislators index's plain-language vocabulary (M2-15 §3.3). Same rules as the legislator
 * page (M2-06 §3.6): plain words, describe and never judge, no colour or icons. Pure.
 */
import type { Chamber, GovernmentLevel } from '@just-us/db';
import { formatCount } from '../legislator-copy.js';

/** The page title and h1. */
export const LEGISLATOR_INDEX_PAGE_TITLE = 'Indiana legislators';

/** The meta description. */
export const LEGISLATOR_INDEX_DESCRIPTION =
  'Everyone who represents Indiana in Congress and in the Indiana General Assembly, with links to the bills they introduced or signed on to and how they voted.';

/** The first paragraph under the h1. */
export const LEGISLATOR_INDEX_INTRO =
  'Everyone who represents Indiana in Congress and in the Indiana General Assembly, listed by chamber. Choose a name to see their bills and votes.';

/** The second paragraph, split around its link to the lookup form. */
export const LEGISLATOR_INDEX_LOOKUP_PROMPT = {
  beforeLink: 'To find the five who represent you, ',
  linkText: 'look up your address',
  afterLink: '.',
} as const;

/** The accessible name of the "On this page" nav (distinct from the header's "Primary"). */
export const LEGISLATOR_INDEX_NAV_LABEL = 'Chambers on this page';

/** The heading of the last group. */
export const FORMER_MEMBERS_HEADING = 'Former members';

/** The paragraph under the "Former members" heading. */
export const FORMER_MEMBERS_INTRO =
  'People who held one of these seats before and are not in office now. Their pages keep the bills and votes we recorded.';

/** Shown instead of the groups when there are no legislators at all. */
export const LEGISLATOR_INDEX_EMPTY_SENTENCE = 'We have no legislators in our records yet.';

/** A row's party: as stored, or the missing-value wording (it leads the detail line). */
export function indexPartyLabel(party: string | null): string {
  return party ?? 'Party not in our records';
}

/** "1 member." | "9 members." | "1,204 members.": the paragraph under a chamber heading. */
export function memberCountSentence(count: number): string {
  return `${formatCount(count)} ${count === 1 ? 'member' : 'members'}.`;
}

/** The district a chamber-group row names (the chamber is already in the heading). */
export interface IndexDistrict {
  readonly name: string;
  readonly number: number | null;
}

/**
 * "statewide" for a U.S. Senator; "District 7" otherwise; a district with no number falls back to
 * its stored name.
 */
export function indexDistrictLabel(
  level: GovernmentLevel,
  chamber: Chamber,
  district: IndexDistrict,
): string {
  if (level === 'federal' && chamber === 'senate') {
    return 'statewide';
  }
  return district.number === null ? district.name : `District ${district.number}`;
}

/** ", takes office ": joins an incoming row's district and its start date. */
export const TAKES_OFFICE_JOINER = ', takes office ';

/** " until ": joins a former row's seat and its end date. */
export const UNTIL_JOINER = ' until ';

/** "seat not in our records": a row with no term at all. */
export const NO_SEAT_DETAIL = 'seat not in our records';
