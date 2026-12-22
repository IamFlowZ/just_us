/**
 * The legislators index's model (M2-15 §3.2): pure. It takes every LegislatorPageView of the build's
 * snapshot and the build's Indiana date, and returns the groups the template prints with the copy
 * already chosen. Seat status comes from M2-06's selectSeatStatus (terms only, never is_active).
 */
import type { Chamber, GovernmentLevel } from '@just-us/db';
import { formatCalendarDate } from '../calendar-dates.js';
import { chamberName, officeTitle, seatPhrase } from '../legislator-copy.js';
import {
  type DateLabel,
  type SeatStatus,
  type StatusSentence,
  selectSeatStatus,
} from '../legislator-page-model.js';
import { LOOKUP_FORM_PATH } from '../lookup/lookup-paths.js';
import type { LegislatorPageView } from '../read-models/legislator-page-view.js';
import type { IsoDate } from '../read-models/view-primitives.js';
import { legislatorPath } from '../site-routes.js';
import {
  FORMER_MEMBERS_HEADING,
  FORMER_MEMBERS_INTRO,
  indexDistrictLabel,
  indexPartyLabel,
  LEGISLATOR_INDEX_DESCRIPTION,
  LEGISLATOR_INDEX_EMPTY_SENTENCE,
  LEGISLATOR_INDEX_INTRO,
  LEGISLATOR_INDEX_LOOKUP_PROMPT,
  LEGISLATOR_INDEX_NAV_LABEL,
  LEGISLATOR_INDEX_PAGE_TITLE,
  memberCountSentence,
  NO_SEAT_DETAIL,
  TAKES_OFFICE_JOINER,
  UNTIL_JOINER,
} from './legislator-index-copy.js';
import { compareLegislatorsByName } from './legislator-name-order.js';

/** Section order on the page; each id is also the section's fragment id ('#indiana-house'). */
export const LEGISLATOR_INDEX_GROUP_IDS = [
  'us-senate',
  'us-house',
  'indiana-senate',
  'indiana-house',
  'former-members',
] as const;
export type LegislatorIndexGroupId = (typeof LEGISLATOR_INDEX_GROUP_IDS)[number];

/** The chamber group of each seat. */
const CHAMBER_GROUP_IDS = {
  federal: { senate: 'us-senate', house: 'us-house' },
  state: { senate: 'indiana-senate', house: 'indiana-house' },
} as const satisfies Record<GovernmentLevel, Record<Chamber, LegislatorIndexGroupId>>;

/** The level and chamber behind each chamber group (for its heading). */
const GROUP_SEATS = {
  'us-senate': { level: 'federal', chamber: 'senate' },
  'us-house': { level: 'federal', chamber: 'house' },
  'indiana-senate': { level: 'state', chamber: 'senate' },
  'indiana-house': { level: 'state', chamber: 'house' },
} as const satisfies Record<
  Exclude<LegislatorIndexGroupId, 'former-members'>,
  { readonly level: GovernmentLevel; readonly chamber: Chamber }
>;

export interface LegislatorIndexRow {
  readonly slug: string;
  /** The link text: the name alone (its purpose comes from the list item, 2.4.4 in context). */
  readonly displayName: string;
  /** legislatorPath(slug): the legislator page type is always built alongside the index. */
  readonly href: `/legislators/${string}`;
  /**
   * The text after the name, split around an optional date for `<time>`:
   * serving  'Republican, District 7' | 'Democratic, statewide'
   * incoming 'Republican, District 7, takes office ' + date
   * former   'Republican, Indiana State Representative for House District 90 until ' + date
   * no seat  'Republican, seat not in our records'
   */
  readonly detail: StatusSentence;
}

export interface LegislatorIndexGroup {
  readonly id: LegislatorIndexGroupId;
  /** 'U.S. Senate' | 'U.S. House' | 'Indiana Senate' | 'Indiana House' | 'Former members' */
  readonly heading: string;
  /** '9 members.' | '1 member.' | the former-members explanation. */
  readonly intro: string;
  /** Non-empty; ordered by compareLegislatorsByName. */
  readonly rows: readonly LegislatorIndexRow[];
}

/** The second intro paragraph: a sentence around a link to the lookup form. */
export interface LookupPrompt {
  readonly beforeLink: string;
  readonly linkText: string;
  readonly href: string;
  readonly afterLink: string;
}

export interface LegislatorIndexModel {
  /** 'Indiana legislators' */
  readonly pageTitle: string;
  readonly description: string;
  readonly intro: string;
  readonly lookupPrompt: LookupPrompt;
  /** The accessible name of the "On this page" nav. */
  readonly navLabel: string;
  /** Groups with at least one row, in LEGISLATOR_INDEX_GROUP_IDS order. */
  readonly groups: readonly LegislatorIndexGroup[];
  /** Set exactly when groups is empty (an empty database still builds the page). */
  readonly emptySentence: string | null;
}

/**
 * Pure. serving or incoming → the chamber group of the seat's term (level + chamber);
 * former or no-seat-on-record → 'former-members'. Status comes from terms only (M2-06 §9).
 */
export function legislatorIndexGroupOf(
  level: GovernmentLevel,
  seat: SeatStatus,
): LegislatorIndexGroupId {
  switch (seat.kind) {
    case 'serving':
    case 'incoming':
      return CHAMBER_GROUP_IDS[level][seat.term.chamber];
    case 'former':
    case 'no-seat-on-record':
      return 'former-members';
  }
}

function impossible(problem: string): never {
  throw new Error(`impossible: ${problem}`);
}

function toDateLabel(isoDate: IsoDate): DateLabel {
  return { label: formatCalendarDate(isoDate), isoDate };
}

function sentence(beforeDate: string, date: DateLabel | null, afterDate: string): StatusSentence {
  return { beforeDate, date, afterDate, text: `${beforeDate}${date?.label ?? ''}${afterDate}` };
}

/**
 * The row's detail line for its seat status (§3.3). The term's party wins over the legislator's.
 * A serving row prints no "since" date; if it ever does, it reads seat.heldSince (M2-23), the value
 * the legislator page prints.
 */
function rowDetail(view: LegislatorPageView, seat: SeatStatus): StatusSentence {
  if (seat.kind === 'no-seat-on-record') {
    return sentence(`${indexPartyLabel(view.party)}, ${NO_SEAT_DETAIL}`, null, '');
  }
  const { term } = seat;
  const party = indexPartyLabel(term.party ?? view.party);
  switch (seat.kind) {
    case 'serving':
      return sentence(
        `${party}, ${indexDistrictLabel(view.level, term.chamber, term.district)}`,
        null,
        '',
      );
    case 'incoming':
      return sentence(
        `${party}, ${indexDistrictLabel(view.level, term.chamber, term.district)}${TAKES_OFFICE_JOINER}`,
        toDateLabel(term.startOn),
        '',
      );
    case 'former':
      return sentence(
        `${party}, ${officeTitle(view.level, term.chamber)} ${seatPhrase(view.level, term.chamber, term.district)}${UNTIL_JOINER}`,
        // selectSeatStatus only calls a term former when it has ended.
        toDateLabel(term.endOn ?? impossible(`former term of ${view.slug} has no end`)),
        '',
      );
  }
}

function groupHeading(id: LegislatorIndexGroupId): string {
  if (id === 'former-members') {
    return FORMER_MEMBERS_HEADING;
  }
  const { level, chamber } = GROUP_SEATS[id];
  return chamberName(level, chamber);
}

function groupIntro(id: LegislatorIndexGroupId, count: number): string {
  return id === 'former-members' ? FORMER_MEMBERS_INTRO : memberCountSentence(count);
}

/**
 * Pure, total, deterministic: same views (in any order) and date → same model. Throws RangeError
 * for an `asOfDate` that is not a calendar date and WebRouteKeyInvalidError for a slug that cannot
 * form a path (as the legislator route would).
 */
export function toLegislatorIndexModel(
  views: readonly LegislatorPageView[],
  asOfDate: IsoDate,
): LegislatorIndexModel {
  // Validates asOfDate (RangeError) before selectSeatStatus compares it as a string.
  formatCalendarDate(asOfDate);
  const placed = views.toSorted(compareLegislatorsByName).map((view) => {
    const seat = selectSeatStatus(view.terms, asOfDate);
    const row: LegislatorIndexRow = {
      slug: view.slug,
      displayName: view.displayName,
      href: legislatorPath(view.slug),
      detail: rowDetail(view, seat),
    };
    return { groupId: legislatorIndexGroupOf(view.level, seat), row };
  });
  const groups = LEGISLATOR_INDEX_GROUP_IDS.flatMap((id): readonly LegislatorIndexGroup[] => {
    const rows = placed.filter((entry) => entry.groupId === id).map((entry) => entry.row);
    return rows.length === 0
      ? []
      : [{ id, heading: groupHeading(id), intro: groupIntro(id, rows.length), rows }];
  });
  return {
    pageTitle: LEGISLATOR_INDEX_PAGE_TITLE,
    description: LEGISLATOR_INDEX_DESCRIPTION,
    intro: LEGISLATOR_INDEX_INTRO,
    lookupPrompt: { ...LEGISLATOR_INDEX_LOOKUP_PROMPT, href: LOOKUP_FORM_PATH },
    navLabel: LEGISLATOR_INDEX_NAV_LABEL,
    groups,
    emptySentence: groups.length === 0 ? LEGISLATOR_INDEX_EMPTY_SENTENCE : null,
  };
}
