/**
 * The vote page's model (M2-08 §3.3): every string the page prints, in order, from M2-05's
 * `VotePageView`. Pure: link gating comes in as `PublishedLinkBuilders`, dates through the shared
 * calendar-dates module. Templates render this and contain markup only.
 */
import { formatCalendarDate, formatDisplayTime } from '../calendar-dates.js';
import type { PublishedLinkBuilders } from '../published-link-builders.js';
import type { VotePageView } from '../read-models/vote-page-view.js';
import { type OfficialRecordLink, toOfficialRecordLink } from './official-record-link.js';
import {
  buildVoteHeadingView,
  type VoteDocumentListView,
  type VoteSubjectView,
} from './vote-heading.js';
import { describeVote } from './vote-key.js';
import { CHAMBER_NAMES, labelMotionKind } from './vote-labels.js';
import { buildVotePositions, type VotePositionsView } from './vote-positions.js';
import { buildVoteResult, type VoteResultView } from './vote-totals.js';

export type { LinkView } from './link-view.js';
export type { OfficialRecordLink } from './official-record-link.js';
export type { VoteDocumentListView, VoteSubjectView } from './vote-heading.js';
export {
  POSITION_COLUMN_SHORT_LABELS,
  POSITION_COLUMNS,
  POSITION_SCOPES,
  type PositionColumn,
  type PositionRowView,
  type PositionScope,
  type VotePositionsView,
} from './vote-positions.js';
export type { VoteResultView, VoteTotalView } from './vote-totals.js';

export interface VoteFact {
  /** 'Chamber' | 'Date' | 'Roll call' | 'Kind of vote' */
  readonly term: string;
  readonly detail: string;
  /** On the Date fact: the <time datetime> value. */
  readonly dateTime?: string;
}

export interface VotePageModel {
  /** BaseLayout pageTitle. */
  readonly documentTitle: string;
  /** BaseLayout heading (the h1). */
  readonly heading: string;
  /** <meta name="description">. */
  readonly description: string;
  readonly facts: readonly VoteFact[];
  readonly subject: VoteSubjectView;
  readonly result: VoteResultView;
  readonly positions: VotePositionsView;
  /** En bloc votes only. */
  readonly documentList: VoteDocumentListView | null;
  readonly officialRecord: OfficialRecordLink | null;
}

export const VOTE_SECTION_HEADINGS = {
  subject: 'What was voted on',
  result: 'Result',
  officialRecord: 'Official record',
} as const;

export const FACT_TERMS = {
  chamber: 'Chamber',
  date: 'Date',
  rollCall: 'Roll call',
  kindOfVote: 'Kind of vote',
} as const;

const NO_ROLL_CALL_NUMBER = 'No roll call number in the official record';
const TIME_ZONE_NAME = 'Eastern time';

/** 1 → '1st', 2 → '2nd' (federal sessions are 1 or 2; the rest for completeness). */
function ordinal(value: number): string {
  const lastTwo = value % 100;
  if (lastTwo >= 11 && lastTwo <= 13) {
    return `${value}th`;
  }
  switch (value % 10) {
    case 1:
      return `${value}st`;
    case 2:
      return `${value}nd`;
    case 3:
      return `${value}rd`;
    default:
      return `${value}th`;
  }
}

function dateFact(view: VotePageView): VoteFact {
  // The date is the legislative date (votedOn); the time of day comes from the instant (F15).
  const date = formatCalendarDate(view.votedOn);
  if (view.votedAt === null) {
    return { term: FACT_TERMS.date, detail: date, dateTime: view.votedOn };
  }
  return {
    term: FACT_TERMS.date,
    detail: `${date}, ${formatDisplayTime(view.votedAt)} ${TIME_ZONE_NAME}`,
    dateTime: view.votedAt,
  };
}

function rollCallFact(view: VotePageView): VoteFact {
  const { rollCallNumber, congressSession, level } = view.routeKey;
  if (rollCallNumber === null) {
    return { term: FACT_TERMS.rollCall, detail: NO_ROLL_CALL_NUMBER };
  }
  if (level === 'federal' && congressSession !== null) {
    return {
      term: FACT_TERMS.rollCall,
      detail: `Roll call ${rollCallNumber} in the ${ordinal(congressSession)} session of the ${view.sessionName}`,
    };
  }
  return {
    term: FACT_TERMS.rollCall,
    detail: `Roll call ${rollCallNumber} of the ${view.sessionName}`,
  };
}

/** Chamber · Date · Roll call · Kind of vote (omitted for null, 'other' or an unknown kind). */
export function buildVoteFacts(view: VotePageView): readonly VoteFact[] {
  const kindOfVote = labelMotionKind(view.motionKind);
  return [
    { term: FACT_TERMS.chamber, detail: CHAMBER_NAMES[view.routeKey.level][view.routeKey.chamber] },
    dateFact(view),
    rollCallFact(view),
    ...(kindOfVote === null ? [] : [{ term: FACT_TERMS.kindOfVote, detail: kindOfVote }]),
  ];
}

/** Pure. Throws only on impossible states (an unknown vote option or source, a malformed date). */
export function toVotePageModel(view: VotePageView, links: PublishedLinkBuilders): VotePageModel {
  const result = buildVoteResult(view);
  const heading = buildVoteHeadingView(view, links, result.resultText);
  return {
    documentTitle: heading.documentTitle,
    heading: heading.heading,
    description: heading.description,
    facts: buildVoteFacts(view),
    subject: heading.subject,
    result,
    positions: buildVotePositions(view, links),
    documentList: heading.documentList,
    officialRecord: toOfficialRecordLink(view.sourceUrl, view.source, describeVote(view)),
  };
}
