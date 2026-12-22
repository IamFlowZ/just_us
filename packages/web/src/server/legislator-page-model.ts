/**
 * The legislator page's model (M2-06 §3.3): pure. It takes M2-05's LegislatorPageView, the build's
 * Indiana date and the link targets, and returns everything the templates print with the copy
 * already chosen, so templates hold only loops and conditionals.
 */
import { CHAMBERS, type Chamber, type GovernmentLevel } from '@just-us/db';
import { formatCalendarDate } from './calendar-dates.js';
import { fitsDocumentTitle } from './document-title.js';
import { WebStoredDataInvalidError } from './errors.js';
import {
  AUTHORITY_SENTENCE,
  asSentence,
  billsIntro,
  chamberName,
  countSentence,
  INTRODUCED_VERB,
  NO_SEAT_STATUS_TRAIL,
  officeArticle,
  officeTitle,
  officialWebsiteLinkText,
  pageDescription,
  partyLabel,
  positionLabel,
  resultLabel,
  roleCopy,
  SEAT_DATE_NOTE,
  SPONSORSHIP_ROLES_BY_LEVEL,
  seatPhrase,
  sourcesSentence,
  voteCaption,
  voteChamberNote,
  votesEmptySentence,
  votesIntro,
} from './legislator-copy.js';
import { type PublishedLinkBuilders, publishedLinkBuilders } from './published-link-builders.js';
import { LEGISLATOR_PAGE_LIMITS } from './read-models/legislator-page-limits.js';
import type {
  LegislatorPageView,
  LegislatorTermView,
  RecentVoteView,
  SponsoredBillView,
  SponsorshipRoleView,
} from './read-models/legislator-page-view.js';
import type { SponsorshipRole } from './read-models/sponsorship-roles.js';
import type { IsoDate } from './read-models/view-primitives.js';
import { heldSeatSince } from './seat-held-since.js';
import { TRUNCATION_MARK, truncateAtWord } from './truncate-at-word.js';

/** Vote descriptions (nominations, en bloc lists, D15) are cut at a word boundary; the vote page has the full text. */
export const VOTE_DESCRIPTION_MAX_CHARACTERS = 240;

/**
 * How the model forms link targets: the bill and vote builders of the shared PublishedLinkBuilders
 * (published-link-builders.ts, one gating mechanism for every page). Injected so tests cover the
 * gated and the linked states. Production passes DEFAULT_LINK_TARGETS: each function returns null
 * while its page type is not built (M2-06 §3.2 link gating), so the dist audit never sees a
 * dangling link.
 */
export type LinkTargets = Pick<PublishedLinkBuilders, 'billHref' | 'voteHref'>;

/** M2-05's billPath and votePath, gated on isPageTypeBuilt (publishedLinkBuilders over PAGE_TYPES). */
export const DEFAULT_LINK_TARGETS: LinkTargets = publishedLinkBuilders();

/** Where the legislator stands relative to the build date. Derived from terms only (not is_active; §9). */
export type SeatStatus =
  | {
      readonly kind: 'serving';
      readonly term: LegislatorTermView;
      /** heldSeatSince(terms, term): the earliest start of the unbroken same-seat run (M2-23). */
      readonly heldSince: IsoDate;
    }
  | { readonly kind: 'incoming'; readonly term: LegislatorTermView }
  | { readonly kind: 'former'; readonly term: LegislatorTermView }
  | { readonly kind: 'no-seat-on-record' };

/** A date as the page prints it: the reading label and the machine value for `<time datetime>`. */
export interface DateLabel {
  readonly label: string;
  readonly isoDate: IsoDate;
}

/**
 * The first paragraph under the h1. Split around its date so the template can wrap the date in
 * `<time>`; `text` is the whole sentence as one string.
 */
export interface StatusSentence {
  readonly beforeDate: string;
  readonly date: DateLabel | null;
  readonly afterDate: string;
  readonly text: string;
}

export interface DetailRow {
  readonly term: string;
  /** The reading text; a date's label when `isoDate` is set. */
  readonly definition: string;
  readonly isoDate: IsoDate | null;
}

export interface OfficialWebsite {
  /** As stored, http(s) only. */
  readonly href: string;
  /** 'carson.house.gov' (www. stripped), shown next to the link. */
  readonly hostLabel: string;
  /** "André Carson's official website" */
  readonly linkText: string;
}

export interface SponsoredBillItem {
  /** Null while the bill page type is not built. */
  readonly href: string | null;
  /** 'S. 1234' | 'HB 1001' */
  readonly billIdentifier: string;
  /** Full official title, never truncated. */
  readonly billTitle: string;
  /** '119th Congress' | '2026 Regular Session' */
  readonly sessionName: string;
  /** 'Cosponsored March 3, 2025' | 'Introduced January 8, 2026' | null when undated. */
  readonly dateLine: DateLabel | null;
}

export interface SponsorshipSection {
  readonly role: SponsorshipRole;
  /** 'Cosponsored' */
  readonly heading: string;
  /** One plain sentence (§3.6). */
  readonly explanation: string;
  /** 'Listed as a cosponsor on 316 bills. The 10 most recent:' | 'None in our records.' */
  readonly countSentence: string;
  readonly items: readonly SponsoredBillItem[];
}

export interface VoteRow {
  /** Null while the vote page type is not built. */
  readonly href: string | null;
  /** 'H.R. 1: One Big Beautiful Bill Act' | truncated description | question */
  readonly label: string;
  /** Shown under the label when it adds information; null when the label is the question. */
  readonly question: string | null;
  /** 'Passed' | 'Failed' | recorded wording when passed is null */
  readonly resultLabel: string;
  /**
   * 'Indiana House' when the vote was cast in a chamber other than the member's seat (a member who
   * moved chambers), or, with no seat on record, whenever the listed votes span both chambers.
   */
  readonly chamberName: string | null;
  /** The line under the label: 'Vote in the Indiana House. On Passage. Result: Passed' | 'Result: Passed'. */
  readonly detailLine: string;
  readonly votedOn: IsoDate;
  /** 'September 30, 2026' */
  readonly votedOnLabel: string;
  /** 'Yes' | 'No' | 'Present' | 'Did not vote' | 'Excused' | 'Other: Johnson (LA)' */
  readonly positionLabel: string;
}

export interface LegislatorPageModel {
  readonly slug: string;
  readonly displayName: string;
  /** Within the document-title limit: 'Todd Young, U.S. Senator for Indiana'. */
  readonly pageTitle: string;
  /** Meta description, one sentence. */
  readonly description: string;
  readonly seat: SeatStatus;
  readonly statusSentence: StatusSentence;
  /** `<dl>` rows except the website. */
  readonly details: readonly DetailRow[];
  /** The approved Q1 caveat, when "In this seat since" is shown. */
  readonly seatDateNote: string | null;
  readonly officialWebsite: OfficialWebsite | null;
  readonly billsIntro: string;
  /** Every role of the level, fixed order, empty ones included. */
  readonly sponsorshipSections: readonly SponsorshipSection[];
  readonly votesIntro: string;
  /** 'How Todd Young voted on the 20 most recent roll calls, newest first' */
  readonly voteCaption: string;
  readonly voteRows: readonly VoteRow[];
  /** Set exactly when voteRows is empty. */
  readonly votesEmptySentence: string | null;
  readonly sourcesSentence: string;
  readonly authoritySentence: string;
}

const HTTP_PROTOCOLS: ReadonlySet<string> = new Set(['http:', 'https:']);
const LEADING_WWW = /^www\./;

function toDateLabel(isoDate: IsoDate): DateLabel {
  return { label: formatCalendarDate(isoDate), isoDate };
}

function covers(term: LegislatorTermView, asOfDate: IsoDate): boolean {
  return term.startOn <= asOfDate && (term.endOn === null || asOfDate <= term.endOn);
}

/** The element with the greatest key (first one on ties), or undefined for an empty list. */
function maxBy<Item>(items: readonly Item[], key: (item: Item) => string): Item | undefined {
  return items.reduce<Item | undefined>(
    (best, item) => (best === undefined || key(item) > key(best) ? item : best),
    undefined,
  );
}

/**
 * Pure, total and deterministic. In order: a term covering the date (latest start wins) is
 * serving; else the earliest future term is incoming; else the latest-ended past term is former;
 * else no-seat-on-record. ISO dates compare correctly as strings. `endOn` is inclusive.
 * A serving status carries `heldSince`, the earliest start of the unbroken same-seat run that ends
 * in the serving term (heldSeatSince, M2-23), so the page and the index share one value.
 */
export function selectSeatStatus(
  terms: readonly LegislatorTermView[],
  asOfDate: IsoDate,
): SeatStatus {
  const serving = maxBy(
    terms.filter((term) => covers(term, asOfDate)),
    (term) => term.startOn,
  );
  if (serving !== undefined) {
    return { kind: 'serving', term: serving, heldSince: heldSeatSince(terms, serving) };
  }
  const future = terms.filter((term) => term.startOn > asOfDate);
  const incoming = future.reduce<LegislatorTermView | undefined>(
    (earliest, term) =>
      earliest === undefined || term.startOn < earliest.startOn ? term : earliest,
    undefined,
  );
  if (incoming !== undefined) {
    return { kind: 'incoming', term: incoming };
  }
  const former = maxBy(
    terms.filter((term) => term.endOn !== null && term.endOn < asOfDate),
    (term) => term.endOn ?? '',
  );
  if (former !== undefined) {
    return { kind: 'former', term: former };
  }
  return { kind: 'no-seat-on-record' };
}

function sentence(beforeDate: string, date: DateLabel | null, afterDate: string): StatusSentence {
  return {
    beforeDate,
    date,
    afterDate,
    text: `${beforeDate}${date?.label ?? ''}${afterDate}`,
  };
}

function statusSentenceOf(
  displayName: string,
  level: GovernmentLevel,
  seat: SeatStatus,
): StatusSentence {
  if (seat.kind === 'no-seat-on-record') {
    return sentence(`${displayName} ${NO_SEAT_STATUS_TRAIL}`, null, '');
  }
  const { chamber, district } = seat.term;
  const office = `${officeArticle(level, chamber)} ${officeTitle(level, chamber)} ${seatPhrase(level, chamber, district)}`;
  switch (seat.kind) {
    case 'serving':
      return sentence(`${displayName} is ${office}.`, null, '');
    case 'incoming':
      return sentence(`${displayName} becomes ${office} on `, toDateLabel(seat.term.startOn), '.');
    case 'former':
      return sentence(
        `${displayName} was ${office} until `,
        // A former term always has an end date (selectSeatStatus only picks ended terms).
        toDateLabel(seat.term.endOn ?? impossible(`former term of ${displayName} has no end`)),
        '.',
      );
  }
}

function impossible(problem: string): never {
  throw new Error(`impossible: ${problem}`);
}

/**
 * The page title candidates in preference order; the first that fits the document-title limit
 * wins (html-validate long-title). A serving title drops its seat phrase when it would be too long
 * ("André Carson, U.S. Representative"); a name too long for any candidate is cut at a word.
 */
function pageTitleOf(displayName: string, level: GovernmentLevel, seat: SeatStatus): string {
  const candidates = ((): readonly string[] => {
    switch (seat.kind) {
      case 'serving': {
        const { chamber, district } = seat.term;
        const title = officeTitle(level, chamber);
        return [
          `${displayName}, ${title} ${seatPhrase(level, chamber, district)}`,
          `${displayName}, ${title}`,
        ];
      }
      case 'incoming':
        return [`${displayName}, incoming ${officeTitle(level, seat.term.chamber)}`];
      case 'former':
        return [`${displayName}, former ${officeTitle(level, seat.term.chamber)}`];
      case 'no-seat-on-record':
        return [`${displayName}, Indiana legislator`];
    }
  })();
  const fitting = [...candidates, displayName].find(fitsDocumentTitle);
  if (fitting !== undefined) {
    return fitting;
  }
  // Cut the name at a word, tightening until its escaped document title fits; a limit of 2 keeps at
  // most one grapheme and '…', which always fits.
  const limits = Array.from(
    { length: displayName.length - 1 },
    (_, index) => displayName.length - index,
  );
  return (
    limits.map((limit) => truncateAtWord(displayName, limit)).find(fitsDocumentTitle) ??
    TRUNCATION_MARK
  );
}

function detailsOf(view: LegislatorPageView, seat: SeatStatus): readonly DetailRow[] {
  const text = (term: string, definition: string): DetailRow => ({
    term,
    definition,
    isoDate: null,
  });
  const date = (term: string, isoDate: IsoDate): DetailRow => ({
    term,
    definition: formatCalendarDate(isoDate),
    isoDate,
  });
  if (seat.kind === 'no-seat-on-record') {
    return [text('Party', partyLabel(view.party))];
  }
  const { term } = seat;
  const seatRows = ((): readonly DetailRow[] => {
    switch (seat.kind) {
      case 'serving':
        return [date('In this seat since', seat.heldSince)];
      case 'incoming':
        return [date('Takes this seat on', term.startOn)];
      case 'former':
        return [
          date(
            'In this seat until',
            term.endOn ?? impossible(`former term of ${view.slug} has no end`),
          ),
        ];
    }
  })();
  return [
    text('Office', officeTitle(view.level, term.chamber)),
    text('District', term.district.name),
    text('Party', partyLabel(term.party ?? view.party)),
    ...seatRows,
  ];
}

function officialWebsiteOf(view: LegislatorPageView): OfficialWebsite | null {
  if (view.websiteUrl === null) {
    return null;
  }
  const location = { table: 'legislators', naturalKey: view.slug, column: 'website_url' };
  if (!URL.canParse(view.websiteUrl)) {
    throw new WebStoredDataInvalidError(location, 'the website is not an absolute URL');
  }
  const url = new URL(view.websiteUrl);
  if (!HTTP_PROTOCOLS.has(url.protocol)) {
    throw new WebStoredDataInvalidError(
      location,
      `the website's scheme ${JSON.stringify(url.protocol)} is not http: or https:`,
    );
  }
  return {
    href: view.websiteUrl,
    hostLabel: url.hostname.replace(LEADING_WWW, ''),
    linkText: officialWebsiteLinkText(view.displayName),
  };
}

function sponsoredBillItem(
  bill: SponsoredBillView,
  activityVerb: string,
  linkTargets: LinkTargets,
): SponsoredBillItem {
  const dateLine = ((): DateLabel | null => {
    if (bill.activityOn === null) {
      return null;
    }
    const verb = ((): string => {
      switch (bill.activityBasis) {
        case 'sponsored':
          return activityVerb;
        case 'introduced':
          return INTRODUCED_VERB;
        case null:
          return impossible(`bill ${bill.billSlug} has an activity date but no basis`);
      }
    })();
    return { label: `${verb} ${formatCalendarDate(bill.activityOn)}`, isoDate: bill.activityOn };
  })();
  return {
    href: linkTargets.billHref(bill.billRouteKey),
    billIdentifier: bill.billIdentifier,
    billTitle: bill.billTitle,
    sessionName: bill.sessionName,
    dateLine,
  };
}

function sponsorshipSectionsOf(
  view: LegislatorPageView,
  linkTargets: LinkTargets,
): readonly SponsorshipSection[] {
  const levelRoles: readonly SponsorshipRole[] = SPONSORSHIP_ROLES_BY_LEVEL[view.level];
  for (const entry of view.sponsorships) {
    if (!levelRoles.includes(entry.role)) {
      const firstBill = entry.recent[0];
      throw new WebStoredDataInvalidError(
        {
          table: 'sponsorships',
          naturalKey: firstBill === undefined ? view.slug : `${view.slug} ${firstBill.billSlug}`,
          column: 'role',
        },
        `role ${JSON.stringify(entry.role)} is not used by ${view.level} legislators (${levelRoles.join(', ')})`,
      );
    }
    if (entry.recent.length > LEGISLATOR_PAGE_LIMITS.sponsorshipsPerRole) {
      impossible(
        `${view.slug} has ${entry.recent.length} ${entry.role} rows, over the limit of ${LEGISLATOR_PAGE_LIMITS.sponsorshipsPerRole}`,
      );
    }
  }
  return levelRoles.map((role) => {
    const copy = roleCopy(view.level, role) ?? impossible(`no copy for ${view.level} ${role}`);
    const entry: SponsorshipRoleView | undefined = view.sponsorships.find(
      (candidate) => candidate.role === role,
    );
    const total = entry?.total ?? 0;
    return {
      role,
      heading: copy.heading,
      explanation: copy.explanation,
      countSentence: countSentence(
        copy.roleNoun,
        total,
        LEGISLATOR_PAGE_LIMITS.sponsorshipsPerRole,
      ),
      items: (entry?.recent ?? []).map((bill) =>
        sponsoredBillItem(bill, copy.activityVerb, linkTargets),
      ),
    };
  });
}

function voteRow(
  vote: RecentVoteView,
  level: GovernmentLevel,
  showChamber: boolean,
  linkTargets: LinkTargets,
): VoteRow {
  const description = vote.description?.trim() ?? '';
  const [label, question] =
    vote.bill !== null
      ? [`${vote.bill.identifier}: ${vote.bill.title}`, vote.question]
      : description.length > 0
        ? [truncateAtWord(description, VOTE_DESCRIPTION_MAX_CHARACTERS), vote.question]
        : [vote.question, null];
  const result = resultLabel(vote.passed, vote.result);
  const voteChamberName = showChamber ? chamberName(level, vote.chamber) : null;
  const parts = [
    ...(voteChamberName === null ? [] : [voteChamberNote(voteChamberName)]),
    ...(question === null ? [] : [asSentence(question)]),
    `Result: ${result}`,
  ];
  return {
    href: linkTargets.voteHref(vote.voteRouteKey),
    label,
    question,
    resultLabel: result,
    chamberName: voteChamberName,
    detailLine: parts.join(' '),
    votedOn: vote.votedOn,
    votedOnLabel: formatCalendarDate(vote.votedOn),
    positionLabel: positionLabel(vote.option, vote.rawOption),
  };
}

/**
 * Pure. `asOfDate` is the Indiana calendar date of the build. Throws (§7):
 * - WebStoredDataInvalidError (sponsorships/role) for a role the level does not use;
 * - WebStoredDataInvalidError (legislators/website_url) for a website that is not http(s);
 * - Error('impossible: …') for a list longer than LEGISLATOR_PAGE_LIMITS (the reader broke its contract);
 * - RangeError for a date that is not a calendar date;
 * - WebRouteKeyInvalidError from the link targets, which propagates.
 */
export function toLegislatorPageModel(
  view: LegislatorPageView,
  asOfDate: IsoDate,
  linkTargets: LinkTargets = DEFAULT_LINK_TARGETS,
): LegislatorPageModel {
  // Validates asOfDate (RangeError) before it is compared as a string.
  formatCalendarDate(asOfDate);
  if (view.recentVotes.length > LEGISLATOR_PAGE_LIMITS.recentVotes) {
    impossible(
      `${view.slug} has ${view.recentVotes.length} recent votes, over the limit of ${LEGISLATOR_PAGE_LIMITS.recentVotes}`,
    );
  }
  const seat = selectSeatStatus(view.terms, asOfDate);
  const seatChamber: Chamber | null = seat.kind === 'no-seat-on-record' ? null : seat.term.chamber;
  // Chambers the listed votes were cast in, House first: the intro names exactly these.
  const voteChambers = CHAMBERS.filter((chamber) =>
    view.recentVotes.some((vote) => vote.chamber === chamber),
  );
  const introChambers =
    voteChambers.length > 0 ? voteChambers : seatChamber === null ? [] : [seatChamber];
  const voteRows = view.recentVotes.map((vote) =>
    voteRow(
      vote,
      view.level,
      seatChamber === null ? voteChambers.length > 1 : vote.chamber !== seatChamber,
      linkTargets,
    ),
  );
  return {
    slug: view.slug,
    displayName: view.displayName,
    pageTitle: pageTitleOf(view.displayName, view.level, seat),
    description: pageDescription(view.displayName),
    seat,
    statusSentence: statusSentenceOf(view.displayName, view.level, seat),
    details: detailsOf(view, seat),
    seatDateNote: seat.kind === 'serving' ? SEAT_DATE_NOTE : null,
    officialWebsite: officialWebsiteOf(view),
    billsIntro: billsIntro(view.displayName),
    sponsorshipSections: sponsorshipSectionsOf(view, linkTargets),
    votesIntro: votesIntro(introChambers.map((chamber) => chamberName(view.level, chamber))),
    voteCaption: voteCaption(view.displayName, voteRows.length),
    voteRows,
    votesEmptySentence:
      voteRows.length === 0
        ? votesEmptySentence(view.displayName, seat.kind === 'serving' || seat.kind === 'incoming')
        : null,
    sourcesSentence: sourcesSentence(view.level),
    authoritySentence: AUTHORITY_SENTENCE,
  };
}
