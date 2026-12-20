/**
 * What the vote was about (M2-08 §5.3, §5.6): the h1, the <title>, the meta description, the "What
 * was voted on" subject and, for en bloc votes, the full list of documents. The bill's title never
 * goes in the h1 (up to 1,955 characters, F17); the official question always leads.
 */
import type { VoteDocument } from '@just-us/db';
import { formatCalendarDate } from '../calendar-dates.js';
import type { PublishedLinkBuilders } from '../published-link-builders.js';
import type { VotePageView } from '../read-models/vote-page-view.js';
import type { LinkView } from './link-view.js';
import { ELLIPSIS, truncateAtWordBoundary } from './truncate-at-word-boundary.js';
import { SHORT_CHAMBER_NAMES } from './vote-labels.js';
import { endSentence } from './vote-totals.js';

export type VoteSubjectView =
  | {
      readonly kind: 'bill';
      /** 'This vote was on' | 'This vote was on amendment S.Amdt. 6776 to' */
      readonly lead: string;
      readonly bill: LinkView;
      readonly billTitle: string;
    }
  | { readonly kind: 'nomination'; readonly text: string }
  | { readonly kind: 'several-documents'; readonly text: string }
  | { readonly kind: 'none'; readonly text: string };

export interface VoteDocumentListView {
  /** 'All 107 nominations in this vote' */
  readonly heading: string;
  /** 'Paul Atkins, of Virginia, to be … (PN 18)' */
  readonly items: readonly string[];
}

export interface VoteHeadingView {
  readonly heading: string;
  /** BaseLayout's pageTitle; with ' | just us' it stays within html-validate's 70-character limit. */
  readonly documentTitle: string;
  readonly description: string;
  readonly subject: VoteSubjectView;
  readonly documentList: VoteDocumentListView | null;
}

/** html-validate `long-title` allows 70 characters of HTML source; BaseLayout appends ' | just us' (10). */
export const DOCUMENT_TITLE_MAX_CHARACTERS = 60;
const TITLE_SEPARATOR = ' — ';
/** Below this many characters for the lead, the whole title is shortened instead. */
const MINIMUM_TITLE_LEAD_CHARACTERS = 12;
/** Senate documents of this type are nominations ('PN 730-11'). */
const NOMINATION_DOCUMENT_TYPE = 'PN';
/** The House stores an amendment as a bare number ('235'); its documents say HAMDT (F13). */
const BARE_AMENDMENT_NUMBER = /^\d+$/;

export const SUBJECT_COPY = {
  lead: 'This vote was on',
  none: 'This roll call was not on a bill or a nomination.',
} as const;

function nonBlank(value: string | null | undefined): string | null {
  return value === null || value === undefined || value.trim() === '' ? null : value.trim();
}

/** 'S.Amdt. 6776' as stored; a bare House number becomes 'H.Amdt. 235'. */
export function formatAmendmentLabel(amendmentNumber: string | null): string | null {
  const stored = nonBlank(amendmentNumber);
  if (stored === null) {
    return null;
  }
  return BARE_AMENDMENT_NUMBER.test(stored) ? `H.Amdt. ${stored}` : stored;
}

/** 'PN 730-11' | 'S.Amdt.' when the number is missing. */
function documentCitation(document: VoteDocument): string {
  const number = nonBlank(document.number);
  return number === null ? document.type : `${document.type} ${number}`;
}

/** '{title} ({type} {number})', or the citation alone when there is no title. */
function documentListItem(document: VoteDocument): string {
  const title = nonBlank(document.title);
  return title === null ? documentCitation(document) : `${title} (${documentCitation(document)})`;
}

/** 'nominations' when every document is a nomination, otherwise 'items'. */
function documentNoun(documents: readonly VoteDocument[], count: number): string {
  const nominations = documents.every((document) => document.type === NOMINATION_DOCUMENT_TYPE);
  if (count === 1) {
    return nominations ? 'nomination' : 'item';
  }
  return nominations ? 'nominations' : 'items';
}

/** The subject the h1 names after the question, or null when the question stands alone. */
function headingSubject(view: VotePageView): string | null {
  if (view.bill !== null) {
    const amendment = formatAmendmentLabel(view.amendmentNumber);
    return amendment === null ? view.bill.identifier : `${amendment} to ${view.bill.identifier}`;
  }
  const [first, ...others] = view.documents;
  if (first === undefined) {
    return null;
  }
  if (others.length === 0) {
    return nonBlank(first.title) ?? nonBlank(view.description) ?? documentCitation(first);
  }
  const count = view.documents.length;
  return `${count} ${documentNoun(view.documents, count)} voted on together`;
}

/** The h1 (§5.3). Indiana questions usually start with the bill (F16) and are used verbatim then. */
export function buildVoteHeading(view: VotePageView): string {
  const question = view.question.trim();
  if (view.routeKey.level === 'state' && view.bill !== null) {
    return question.startsWith(view.bill.identifier)
      ? question
      : `${view.bill.identifier}: ${question}`;
  }
  const subject = headingSubject(view);
  return subject === null ? question : `${question}: ${subject}`;
}

const FOUR_DIGIT_YEAR = /^\d{4}$/;

/**
 * The session as the title names it: the calendar year of a federal vote (each session of a Congress
 * is a calendar year), an Indiana regular session by its year ('2026', even for its Organization Day
 * votes the November before), any other session by its name.
 */
function titleSessionLabel(view: VotePageView): string {
  if (view.routeKey.level === 'federal') {
    return view.votedOn.slice(0, 4);
  }
  return FOUR_DIGIT_YEAR.test(view.routeKey.sessionIdentifier)
    ? view.routeKey.sessionIdentifier
    : view.sessionName;
}

/** 'U.S. House roll call 100, 2026' | 'Indiana House roll call 8, 2026'. */
function rollCallIdentifier(view: VotePageView): string {
  const chamber = SHORT_CHAMBER_NAMES[view.routeKey.level][view.routeKey.chamber];
  return view.routeKey.rollCallNumber === null
    ? `${chamber} vote, ${formatCalendarDate(view.votedOn)}`
    : `${chamber} roll call ${view.routeKey.rollCallNumber}, ${titleSessionLabel(view)}`;
}

/** What Astro escapes in text, and the length of each escape (html-escaper: & < > ' "). */
const HTML_ESCAPE_LENGTHS: Readonly<Record<string, number>> = {
  '&': '&amp;'.length,
  '<': '&lt;'.length,
  '>': '&gt;'.length,
  "'": '&#39;'.length,
  '"': '&quot;'.length,
};

/**
 * The length of `text` as it appears in the built HTML. html-validate's long-title measures the
 * source, so "O'Brien" counts 11, not 7 (three Indiana House titles failed on dev before this).
 */
export function htmlEscapedLength(text: string): number {
  let length = 0;
  for (const character of text) {
    length += HTML_ESCAPE_LENGTHS[character] ?? character.length;
  }
  return length;
}

/** truncateAtWordBoundary, tightened until the escaped text fits `maxCharacters`. */
function fitEscaped(text: string, maxCharacters: number): string {
  for (let budget = maxCharacters; budget >= 2; budget -= 1) {
    const shortened = truncateAtWordBoundary(text, budget);
    if (htmlEscapedLength(shortened) <= maxCharacters) {
      return shortened;
    }
  }
  throw new RangeError(`Cannot fit ${JSON.stringify(text)} in ${maxCharacters} escaped characters`);
}

/**
 * What the title names before the roll call: the bill first when there is one, because a shortened
 * question alone ('On Motion to…') says little in a tab or a search result.
 */
function titleLead(view: VotePageView, heading: string): string {
  if (view.bill === null || view.routeKey.level === 'state') {
    // Indiana headings already start with the bill identifier (F16) or are prefixed with it.
    return heading;
  }
  const subject = headingSubject(view) ?? view.bill.identifier;
  return `${subject}: ${view.question.trim()}`;
}

/**
 * '{bill}: {question} — {chamber} roll call {n}, {year}', or '{h1} — …' without a bill; the lead is
 * shortened at a word so the whole stays within DOCUMENT_TITLE_MAX_CHARACTERS.
 */
export function buildDocumentTitle(view: VotePageView, heading: string): string {
  const lead = titleLead(view, heading);
  const identifier = `${TITLE_SEPARATOR}${rollCallIdentifier(view)}`;
  const room = DOCUMENT_TITLE_MAX_CHARACTERS - htmlEscapedLength(identifier);
  if (room < MINIMUM_TITLE_LEAD_CHARACTERS) {
    // Only a long session name gets here: shorten the whole rather than leave the lead unreadable.
    return fitEscaped(`${lead}${identifier}`, DOCUMENT_TITLE_MAX_CHARACTERS);
  }
  const shortened = fitEscaped(lead, room);
  const subject = view.bill === null ? null : headingSubject(view);
  // When no word of the question survives, the bill alone reads better than 'H.R. 1:…'.
  return subject !== null && shortened === `${subject}${ELLIPSIS}`
    ? `${subject}${identifier}`
    : `${shortened}${identifier}`;
}

/** "Indiana's members of the U.S. House" | "Indiana's U.S. senators" | 'Indiana representatives' | 'Indiana senators' */
function whoVoted(view: VotePageView): string {
  const { level, chamber } = view.routeKey;
  if (level === 'federal') {
    return chamber === 'house' ? "Indiana's members of the U.S. House" : "Indiana's U.S. senators";
  }
  return chamber === 'house' ? 'Indiana representatives' : 'Indiana senators';
}

/** 'How Indiana's members of the U.S. House voted on roll call 100, March 25, 2026: On Motion to Recommit, H.R. 5103. Result: Failed.' */
export function buildVoteDescription(view: VotePageView, resultText: string): string {
  const question = view.question.trim();
  const subject = view.routeKey.level === 'state' ? null : headingSubject(view);
  const about =
    view.routeKey.level === 'state'
      ? buildVoteHeading(view)
      : subject === null
        ? question
        : `${question}, ${subject}`;
  const rollCall =
    view.routeKey.rollCallNumber === null
      ? 'a roll call'
      : `roll call ${view.routeKey.rollCallNumber}`;
  return `How ${whoVoted(view)} voted on ${rollCall}, ${formatCalendarDate(view.votedOn)}: ${endSentence(about)} Result: ${endSentence(resultText)}`;
}

/** "What was voted on" (§5.6). */
export function buildVoteSubject(
  view: VotePageView,
  links: PublishedLinkBuilders,
): VoteSubjectView {
  if (view.bill !== null) {
    const amendment = formatAmendmentLabel(view.amendmentNumber);
    return {
      kind: 'bill',
      lead:
        amendment === null ? SUBJECT_COPY.lead : `${SUBJECT_COPY.lead} amendment ${amendment} to`,
      bill: { href: links.billHref(view.bill.routeKey), text: view.bill.identifier },
      billTitle: view.bill.title,
    };
  }
  const [first, ...others] = view.documents;
  if (first === undefined) {
    return { kind: 'none', text: SUBJECT_COPY.none };
  }
  if (others.length === 0) {
    return {
      kind: 'nomination',
      text: nonBlank(first.title) ?? nonBlank(view.description) ?? documentCitation(first),
    };
  }
  const count = view.documents.length;
  return {
    kind: 'several-documents',
    text: `${count} ${documentNoun(view.documents, count)}, voted on together. The full list is below.`,
  };
}

/** En bloc votes only: every document, in file order. The long `description` repeats them, so it is not printed. */
export function buildVoteDocumentList(view: VotePageView): VoteDocumentListView | null {
  if (view.bill !== null || view.documents.length < 2) {
    return null;
  }
  const count = view.documents.length;
  return {
    heading: `All ${count} ${documentNoun(view.documents, count)} in this vote`,
    items: view.documents.map(documentListItem),
  };
}

/** Everything §5.3 and §5.6 define. Pure. */
export function buildVoteHeadingView(
  view: VotePageView,
  links: PublishedLinkBuilders,
  resultText: string,
): VoteHeadingView {
  const heading = buildVoteHeading(view);
  return {
    heading,
    documentTitle: buildDocumentTitle(view, heading),
    description: buildVoteDescription(view, resultText),
    subject: buildVoteSubject(view, links),
    documentList: buildVoteDocumentList(view),
  };
}
