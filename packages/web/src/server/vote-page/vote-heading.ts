/**
 * What the vote was about (M2-08 §5.3, §5.6): the h1, the <title>, the meta description, the "What
 * was voted on" subject and, for en bloc votes, the full list of documents. The bill's title never
 * goes in the h1 (up to 1,955 characters, F17); the official question always leads.
 */
import type { VoteDocument } from '@just-us/db';
import { formatCalendarDate } from '../calendar-dates.js';
import {
  fitsDocumentTitle,
  formatDocumentTitle,
  MAX_DOCUMENT_TITLE_CHARACTERS,
} from '../document-title.js';
import { WebStoredDataInvalidError } from '../errors.js';
import { escapedLength } from '../escape-html-text.js';
import type { PublishedLinkBuilders } from '../published-link-builders.js';
import type { VotePageView } from '../read-models/vote-page-view.js';
import { TRUNCATION_MARK, truncateAtWord } from '../truncate-at-word.js';
import type { LinkView } from './link-view.js';
import { describeVote } from './vote-key.js';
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
  /** BaseLayout's pageTitle; formatDocumentTitle(documentTitle) fits html-validate's long-title. */
  readonly documentTitle: string;
  readonly description: string;
  readonly subject: VoteSubjectView;
  readonly documentList: VoteDocumentListView | null;
}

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
const CONGRESS_NUMBER = /^[1-9]\d*$/;
/** The 1st Congress's first session was 1789; each Congress since has two calendar-year sessions. */
const YEAR_BEFORE_FIRST_CONGRESS = 1787;

/**
 * The calendar year of a session of Congress, from the Congress and session (119th, 2nd → 2026),
 * never from the vote date: a first session can run into the next January. Throws
 * WebStoredDataInvalidError when the session identifier is not a Congress number.
 */
export function congressSessionYear(sessionIdentifier: string, congressSession: number): number {
  if (!CONGRESS_NUMBER.test(sessionIdentifier)) {
    throw new WebStoredDataInvalidError(
      {
        table: 'legislative_sessions',
        naturalKey: `federal ${sessionIdentifier}`,
        column: 'identifier',
      },
      'a federal session identifier must be a Congress number',
    );
  }
  return YEAR_BEFORE_FIRST_CONGRESS + 2 * Number(sessionIdentifier) + (congressSession - 1);
}

/**
 * The session as the title names it: a federal session by its calendar year, an Indiana regular
 * session by its year ('2026', even for its Organization Day votes the November before), any other
 * session by its name.
 */
function titleSessionLabel(view: VotePageView): string {
  const { level, sessionIdentifier, congressSession } = view.routeKey;
  if (level === 'federal' && congressSession !== null) {
    return String(congressSessionYear(sessionIdentifier, congressSession));
  }
  return FOUR_DIGIT_YEAR.test(sessionIdentifier) ? sessionIdentifier : view.sessionName;
}

/** 'U.S. House roll call 100, 2026' | 'Indiana House roll call 8, 2026'. */
function rollCallIdentifier(view: VotePageView): string {
  const chamber = SHORT_CHAMBER_NAMES[view.routeKey.level][view.routeKey.chamber];
  return view.routeKey.rollCallNumber === null
    ? `${chamber} vote, ${formatCalendarDate(view.votedOn)}`
    : `${chamber} roll call ${view.routeKey.rollCallNumber}, ${titleSessionLabel(view)}`;
}

/**
 * `lead` shortened at a word (main's truncateAtWord) until `lead + suffix` fits the document title
 * (document-title.ts: escaped, with ' | just us'). Throws WebStoredDataInvalidError when not even
 * two characters of the lead fit, which only an absurd session name could cause.
 */
function fitTitleLead(view: VotePageView, lead: string, suffix: string): string {
  const room = MAX_DOCUMENT_TITLE_CHARACTERS - escapedLength(formatDocumentTitle(suffix));
  for (let budget = Math.min(room, lead.length); budget >= 2; budget -= 1) {
    const shortened = truncateAtWord(lead, budget);
    if (fitsDocumentTitle(`${shortened}${suffix}`)) {
      return shortened;
    }
  }
  throw new WebStoredDataInvalidError(
    { table: 'votes', naturalKey: describeVote(view), column: 'question' },
    'no document title of the required length can be formed',
  );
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
 * shortened at a word so the document title fits html-validate's long-title (document-title.ts).
 */
export function buildDocumentTitle(view: VotePageView, heading: string): string {
  const lead = titleLead(view, heading);
  const identifier = `${TITLE_SEPARATOR}${rollCallIdentifier(view)}`;
  if (fitsDocumentTitle(`${lead}${identifier}`)) {
    return `${lead}${identifier}`;
  }
  const room = MAX_DOCUMENT_TITLE_CHARACTERS - escapedLength(formatDocumentTitle(identifier));
  if (room < MINIMUM_TITLE_LEAD_CHARACTERS) {
    // Only a long session name gets here: shorten the whole rather than leave the lead unreadable.
    return fitTitleLead(view, `${lead}${identifier}`, '');
  }
  const shortened = fitTitleLead(view, lead, identifier);
  const subject = view.bill === null ? null : headingSubject(view);
  // When no word of the question survives ('H.R. 1:…'), the bill alone reads better.
  const keptBeyondSubject =
    subject === null
      ? Number.POSITIVE_INFINITY
      : shortened.length - TRUNCATION_MARK.length - subject.length;
  return subject !== null && keptBeyondSubject <= 1 && shortened.startsWith(subject)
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

/** Search results and link previews cut longer descriptions; ours is cut where it keeps the result. */
export const VOTE_META_DESCRIPTION_MAX_CHARACTERS = 160;
/** Below this many characters for a question without a bill, the whole description is shortened instead. */
const MINIMUM_DESCRIPTION_QUESTION_CHARACTERS = 20;
/** The same when a bill follows: naming the bill matters more than a long piece of the question. */
const MINIMUM_DESCRIPTION_QUESTION_CHARACTERS_BEFORE_BILL = 8;

/**
 * 'How Indiana's members of the U.S. House voted on roll call 100, March 25, 2026: On Motion to Recommit, H.R. 5103. Result: Failed.'
 * At most VOTE_META_DESCRIPTION_MAX_CHARACTERS: a long question is cut at a word, and the
 * result and the bill it was on are kept whole.
 */
export function buildVoteDescription(view: VotePageView, resultText: string): string {
  const officialQuestion = view.question.trim();
  const subject = view.routeKey.level === 'state' ? null : headingSubject(view);
  const about =
    view.routeKey.level === 'state'
      ? buildVoteHeading(view)
      : subject === null
        ? officialQuestion
        : `${officialQuestion}, ${subject}`;
  const rollCall =
    view.routeKey.rollCallNumber === null
      ? 'a roll call'
      : `roll call ${view.routeKey.rollCallNumber}`;
  // A federal bill's citation ends the text about the vote, so it is kept apart from the question that
  // may be cut. An Indiana heading starts with the bill, and a nominee's long title may itself be cut.
  const billSuffix = view.bill === null || subject === null ? '' : `, ${subject}.`;
  const lead = `How ${whoVoted(view)} voted on ${rollCall}, ${formatCalendarDate(view.votedOn)}: `;
  const wholeQuestion = endSentence(about);
  const result = ` Result: ${endSentence(resultText)}`;
  const description = `${lead}${wholeQuestion}${result}`;
  if (description.length <= VOTE_META_DESCRIPTION_MAX_CHARACTERS) {
    return description;
  }
  const [cuttableQuestion, minimumRoom] =
    billSuffix === ''
      ? [wholeQuestion, MINIMUM_DESCRIPTION_QUESTION_CHARACTERS]
      : [officialQuestion, MINIMUM_DESCRIPTION_QUESTION_CHARACTERS_BEFORE_BILL];
  const questionRoom =
    VOTE_META_DESCRIPTION_MAX_CHARACTERS - lead.length - billSuffix.length - result.length;
  return questionRoom < minimumRoom
    ? truncateAtWord(description, VOTE_META_DESCRIPTION_MAX_CHARACTERS)
    : `${lead}${truncateAtWord(cuttableQuestion, questionRoom)}${billSuffix}${result}`;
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
