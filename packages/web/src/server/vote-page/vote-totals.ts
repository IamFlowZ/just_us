/**
 * The Result section (M2-08 §5.4): result text, chamber-wide totals, majority required and the Vice
 * President's tie-break. Federal totals are chamber-wide and never equal the Indiana-only positions
 * (F8); Indiana totals split "excused" from "did not vote" using the positions when they agree.
 */
import type { VoteOption } from '@just-us/db';
import type { VotePageView } from '../read-models/vote-page-view.js';
import { CHAMBER_NAMES, labelMajorityRequirement, VOTE_OPTION_LABELS } from './vote-labels.js';

export interface VoteTotalView {
  readonly label: string;
  readonly count: number;
}

export interface VoteResultView {
  /** 'Passed' | 'Nomination Confirmed' | 'Johnson (LA)' */
  readonly resultText: string;
  /** 'Result: Failed.' */
  readonly resultSentence: string;
  /** In display order; empty when the members named candidates instead (`noCountText`). */
  readonly totals: readonly VoteTotalView[];
  /** Replaces the totals when every count is 0 and members named candidates (the Speaker election, F7). */
  readonly noCountText: string | null;
  /** 'These totals count the whole U.S. House.'; null when there are no totals. */
  readonly totalsScopeNote: string | null;
  /** 'Two-thirds (2/3)' */
  readonly majorityRequired: string | null;
  /** 'Majority required: Two-thirds (2/3).' */
  readonly majorityRequiredSentence: string | null;
  /** 'The vote was tied. The Vice President of the United States broke the tie by voting yes.' */
  readonly tieBreakText: string | null;
}

export const RESULT_COPY = {
  passed: 'Passed',
  failed: 'Failed',
  noCount: 'Members voted by naming a candidate, so there is no yes or no count.',
  didNotVoteIncludingExcused: 'Did not vote (includes excused)',
  resultLead: 'Result:',
  majorityRequiredLead: 'Majority required:',
} as const;

/** Appends a period unless the text already ends a sentence ('Point of Order Well Taken.' stays). */
export function endSentence(text: string): string {
  return /[.!?]$/.test(text) ? text : `${text}.`;
}

/** Indiana's stored `pass`/`fail` is not plain English (F10); federal results are source wording. */
export function toResultText(view: VotePageView): string {
  if (view.source === 'openstates' && view.passed !== null) {
    return view.passed ? RESULT_COPY.passed : RESULT_COPY.failed;
  }
  return view.result;
}

/** How many live positions chose each option. */
export function tallyPositionOptions(view: VotePageView): Readonly<Record<VoteOption, number>> {
  const tally: Record<VoteOption, number> = {
    yes: 0,
    no: 0,
    present: 0,
    not_voting: 0,
    excused: 0,
    other: 0,
  };
  for (const position of view.positions) {
    tally[position.option] += 1;
  }
  return tally;
}

function federalTotals(view: VotePageView): readonly VoteTotalView[] {
  return [
    { label: VOTE_OPTION_LABELS.yes, count: view.counts.yes },
    { label: VOTE_OPTION_LABELS.no, count: view.counts.no },
    // Present is a real option in both houses of Congress, so it shows even at 0.
    { label: VOTE_OPTION_LABELS.present, count: view.counts.present },
    { label: VOTE_OPTION_LABELS.not_voting, count: view.counts.notVoting },
  ];
}

/**
 * Indiana stores `not_voting_count` = excused + not voting (F8). When the positions agree with the
 * stored counts the split is shown; otherwise the stored four counts, with a label that says so.
 */
function indianaTotals(view: VotePageView): readonly VoteTotalView[] {
  const tally = tallyPositionOptions(view);
  const positionsAgree =
    tally.other === 0 &&
    tally.yes === view.counts.yes &&
    tally.no === view.counts.no &&
    tally.present === view.counts.present &&
    tally.excused + tally.not_voting === view.counts.notVoting;
  const present =
    view.counts.present > 0
      ? [{ label: VOTE_OPTION_LABELS.present, count: view.counts.present }]
      : [];
  const yesAndNo = [
    { label: VOTE_OPTION_LABELS.yes, count: view.counts.yes },
    { label: VOTE_OPTION_LABELS.no, count: view.counts.no },
  ];
  if (positionsAgree) {
    return [
      ...yesAndNo,
      ...present,
      { label: VOTE_OPTION_LABELS.excused, count: tally.excused },
      { label: VOTE_OPTION_LABELS.not_voting, count: tally.not_voting },
    ];
  }
  return [
    ...yesAndNo,
    ...present,
    { label: RESULT_COPY.didNotVoteIncludingExcused, count: view.counts.notVoting },
  ];
}

/** True for the Speaker election: no yes/no/present/not-voting count, and members named candidates. */
export function isCandidateVote(view: VotePageView): boolean {
  const { yes, no, present, notVoting } = view.counts;
  return (
    yes + no + present + notVoting === 0 &&
    view.positions.some((position) => position.option === 'other')
  );
}

function tieBreakText(view: VotePageView): string | null {
  if (view.tieBreaker === null) {
    return null;
  }
  const byWhom = view.tieBreaker.byWhom.trim();
  // The Senate writes 'Vice President of the United States'; the sentence supplies the article.
  const subject = /^the\s/i.test(byWhom) ? byWhom : `The ${byWhom}`;
  return `The vote was tied. ${subject} broke the tie by voting ${view.tieBreaker.option}.`;
}

/** The Result section's view. Pure. */
export function buildVoteResult(view: VotePageView): VoteResultView {
  const chamberName = CHAMBER_NAMES[view.routeKey.level][view.routeKey.chamber];
  const candidateVote = isCandidateVote(view);
  const totals = candidateVote
    ? []
    : view.routeKey.level === 'federal'
      ? federalTotals(view)
      : indianaTotals(view);
  const resultText = toResultText(view);
  const majorityRequired = labelMajorityRequirement(view.majorityRequirement);
  return {
    resultText,
    resultSentence: endSentence(`${RESULT_COPY.resultLead} ${resultText}`),
    totals,
    noCountText: candidateVote ? RESULT_COPY.noCount : null,
    totalsScopeNote: candidateVote ? null : `These totals count the whole ${chamberName}.`,
    majorityRequired,
    majorityRequiredSentence:
      majorityRequired === null
        ? null
        : endSentence(`${RESULT_COPY.majorityRequiredLead} ${majorityRequired}`),
    tieBreakText: tieBreakText(view),
  };
}
