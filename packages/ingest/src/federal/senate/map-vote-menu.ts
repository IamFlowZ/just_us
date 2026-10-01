import { assignMenuVoteDates, parseVoteNumber } from './menu-dates.js';
import { flattenSenateQuestion } from './senate-question.js';
import { senateInvariantError } from './senate-xml-invariants.js';
import { type CongressSession, sessionYear } from './support/calendar.js';
import { MENU_DATA_UNAVAILABLE, type VoteMenuDocument } from './vote-menu-schema.js';

/** One issue / question / result of a menu entry (an en bloc entry has many). */
export interface SenateVoteMenuMatter {
  readonly issue: string;
  readonly question: string;
  readonly result: string;
}

/** One `<vote>` of the menu. */
export interface SenateVoteMenuEntry {
  readonly voteNumber: number;
  /** 'YYYY-MM-DD'; the year is derived from congress/session. */
  readonly votedOn: string;
  readonly isEnBloc: boolean;
  /**
   * False for `<vote data_available="no">` (a secret session): no matters, empty tallies, and a
   * detail that lists every senator as Not Voting. Such entries are never fetched.
   */
  readonly dataAvailable: boolean;
  /** One for an ordinary vote, n (74) for en bloc, none when data is unavailable. */
  readonly matters: readonly SenateVoteMenuMatter[];
  readonly yeas: number;
  readonly nays: number;
  readonly title: string;
}

/** A session's vote menu. */
export interface SenateVoteMenu {
  readonly congress: number;
  readonly session: CongressSession;
  readonly sessionYear: number;
  /** Ascending voteNumber; numbers may have gaps. */
  readonly entries: readonly SenateVoteMenuEntry[];
}

type MenuVote = Extract<VoteMenuDocument['vote_summary']['votes'], object>['vote'][number];

/** SourceDataError key of a session's menu: 'menu 119-2'. */
export function voteMenuKey(congress: number, session: CongressSession): string {
  return `menu ${congress}-${session}`;
}

/** '' → 0; digits → the number (the schema guarantees digits). */
export function parseTallyCount(text: string): number {
  return text === '' ? 0 : Number(text);
}

function menuMatters(
  vote: MenuVote,
  fail: (detail: string) => Error,
): {
  readonly isEnBloc: boolean;
  readonly matters: readonly SenateVoteMenuMatter[];
} {
  if (vote.en_bloc !== undefined) {
    return {
      isEnBloc: true,
      matters: vote.en_bloc.matter.map((matter) => ({
        issue: matter.issue,
        question: flattenSenateQuestion(matter.question),
        result: matter.result,
      })),
    };
  }
  if (vote.question === undefined || vote.result === undefined) {
    throw fail(`vote ${vote.vote_number} has neither question/result nor en_bloc`);
  }
  return {
    isEnBloc: false,
    matters: [
      {
        issue: vote.issue ?? '',
        question: flattenSenateQuestion(vote.question),
        result: vote.result,
      },
    ],
  };
}

/**
 * Pure. Validates identity (congress/session and `congress_year` against sessionYear), numbers
 * (unique) and dates (year derived, January rollover), and flattens questions. `votes: ''` → zero
 * entries. Throws SourceDataError with `invariant` on any violation.
 */
export function mapVoteMenu(
  document: VoteMenuDocument,
  requested: { readonly congress: number; readonly session: CongressSession },
): SenateVoteMenu {
  const summary = document.vote_summary;
  const key = voteMenuKey(requested.congress, requested.session);
  const fail = (
    invariant: Parameters<typeof senateInvariantError>[0]['invariant'],
    detail: string,
    context?: Readonly<Record<string, unknown>>,
  ): Error =>
    senateInvariantError({
      entity: 'senate-vote-menu',
      key,
      invariant,
      detail,
      ...(context === undefined ? {} : { context }),
    });

  if (
    Number(summary.congress) !== requested.congress ||
    Number(summary.session) !== requested.session
  ) {
    throw fail('session-identity-mismatch', `document is ${summary.congress}-${summary.session}`);
  }
  const firstYear = sessionYear(requested.congress, requested.session);
  if (Number(summary.congress_year) !== firstYear) {
    throw fail('congress-year-mismatch', `congress_year ${summary.congress_year} ≠ ${firstYear}`);
  }
  const votes: readonly MenuVote[] = summary.votes === '' ? [] : summary.votes.vote;
  const numbered = votes.map((vote) => ({ vote, voteNumber: parseVoteNumber(vote.vote_number) }));
  const seenNumbers = new Set<number>();
  for (const { voteNumber } of numbered) {
    if (seenNumbers.has(voteNumber)) {
      throw fail('duplicate-vote-number', `vote ${voteNumber} is listed twice`);
    }
    seenNumbers.add(voteNumber);
  }
  const dates = assignMenuVoteDates(
    numbered.map(({ vote, voteNumber }) => ({ voteNumber, dayMonth: vote.vote_date })),
    firstYear,
  );
  if (!dates.ok) {
    throw fail(
      'invalid-menu-date',
      `vote ${dates.error.voteNumber} '${dates.error.dayMonth}': ${dates.error.reason}`,
      { ...dates.error },
    );
  }
  const entries = numbered
    .toSorted((left, right) => left.voteNumber - right.voteNumber)
    .map(({ vote, voteNumber }): SenateVoteMenuEntry => {
      const dataAvailable = vote['@_data_available'] !== MENU_DATA_UNAVAILABLE;
      const { isEnBloc, matters } = dataAvailable
        ? menuMatters(vote, (detail) => fail('menu-entry-shape', detail))
        : { isEnBloc: false, matters: [] };
      const votedOn = dates.value.get(voteNumber);
      if (votedOn === undefined) {
        throw new Error(`Unreachable: no menu date assigned to vote ${voteNumber}`);
      }
      return {
        voteNumber,
        votedOn,
        isEnBloc,
        dataAvailable,
        matters,
        yeas: parseTallyCount(vote.vote_tally.yeas),
        nays: parseTallyCount(vote.vote_tally.nays),
        title: vote.title,
      };
    });
  return {
    congress: requested.congress,
    session: requested.session,
    sessionYear: firstYear,
    entries,
  };
}
