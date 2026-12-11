import type { SenateVoteMenu } from './map-vote-menu.js';

/** A vote already stored for the scope (live rows only). */
export interface KnownSenateVote {
  readonly voteNumber: number;
  /** 'YYYY-MM-DD' */
  readonly votedOn: string;
  readonly contentSha256: string | null;
}

/** How a session run decides what to fetch. */
export type VoteFetchMode =
  /** Every menu vote; the menu is fetched unconditionally. */
  | { readonly kind: 'full-pass' }
  /** New numbers plus votes dated on or after `sinceDate` (Eastern 'YYYY-MM-DD'). */
  | { readonly kind: 'incremental'; readonly sinceDate: string };

/** Why a vote is fetched. */
export const VOTE_FETCH_REASONS = ['new', 'since-window', 'full-pass'] as const;
/** One of {@link VOTE_FETCH_REASONS}. */
export type VoteFetchReason = (typeof VOTE_FETCH_REASONS)[number];

/** One detail to fetch. */
export interface PlannedVoteFetch {
  readonly voteNumber: number;
  /** Menu date (or the stored date on a 304); the watermark hold if the fetch fails. */
  readonly votedOn: string;
  readonly reason: VoteFetchReason;
}

/** What a session run fetches, what it deliberately leaves alone, and what a full pass keeps live. */
export interface VoteFetchPlan {
  /** Ascending voteNumber, each at most once ('new' wins over 'since-window'). */
  readonly fetches: readonly PlannedVoteFetch[];
  /** Known votes not re-fetched this run (→ counts.skipped); never one of knownMissingFromMenu. */
  readonly skippedKnown: number;
  /** Menu entries marked data_available="no" (secret sessions): never fetched (→ counts.skipped). */
  readonly unavailable: readonly number[];
  /**
   * Full pass only (else empty), ascending: known votes the menu no longer lists. They have
   * vanished from the source, so the run marks them removed (→ counts.removed), never deletes them.
   */
  readonly knownMissingFromMenu: readonly number[];
  /**
   * Full pass only (else null), ascending: every vote number the menu lists, secret-session
   * entries included (they are listed, so they have not vanished). These stay live; every other
   * live vote of the scope is marked removed. Null: the run marks nothing.
   */
  readonly keepVoteNumbers: readonly number[] | null;
}

/** Ascending vote number: the order every plan's fetches are in, whatever the input order. */
function byVoteNumber(
  left: { readonly voteNumber: number },
  right: { readonly voteNumber: number },
): number {
  return left.voteNumber - right.voteNumber;
}

/**
 * Pure.
 * - menu !== null: new = menu − known; since-window = known menu entries dated ≥ sinceDate;
 *   full-pass = every menu entry. Entries without data (secret sessions) are never fetched.
 * - menu === null (a 304): new = ∅; since-window = known votes dated ≥ sinceDate, because a 304
 *   menu does not prove the details are unchanged.
 * - Removal, full pass only: the menu lists every vote of the session, so a known vote missing
 *   from it has vanished (keep = the menu's numbers). An incremental run never marks, even on a
 *   200: the full pass fetches the menu unconditionally and re-checks every vote it lists, so it
 *   is the one run that reconciles the whole session (weekly for the latest session, on `--refresh`,
 *   and on a scope's first run), and a transient bad menu cannot reach the frequent incremental
 *   path. A wrong mark heals: the next menu that lists the vote plans it as new, and the loader
 *   restores the same row. Before acting on the plan, the session checks the menu with
 *   `findMenuLoss` (menu-loss-guard.ts): a menu that would lose stored votes (empty, older than the
 *   last trusted menu, or more vanished votes than the run allows) is refused, and the session
 *   re-plans it as a non-marking incremental run (M1-08 P5), so a truncated menu never marks.
 * @throws Error for a full pass without a menu (a programmer error: a full pass never sends
 * If-Modified-Since).
 */
export function planVoteFetches(
  menu: SenateVoteMenu | null,
  known: ReadonlyMap<number, KnownSenateVote>,
  mode: VoteFetchMode,
): VoteFetchPlan {
  if (menu === null) {
    if (mode.kind === 'full-pass') {
      throw new Error(
        'planVoteFetches: a full pass needs the menu (it is fetched unconditionally)',
      );
    }
    const fetches = [...known.values()]
      .filter((vote) => vote.votedOn >= mode.sinceDate)
      .toSorted(byVoteNumber)
      .map(
        (vote): PlannedVoteFetch => ({
          voteNumber: vote.voteNumber,
          votedOn: vote.votedOn,
          reason: 'since-window',
        }),
      );
    return {
      fetches,
      skippedKnown: known.size - fetches.length,
      unavailable: [],
      knownMissingFromMenu: [],
      keepVoteNumbers: null,
    };
  }

  const unavailable = menu.entries.filter((entry) => !entry.dataAvailable);
  const fetches = menu.entries
    .filter((entry) => entry.dataAvailable)
    .flatMap((entry): readonly PlannedVoteFetch[] => {
      const planned = (reason: VoteFetchReason): readonly PlannedVoteFetch[] => [
        { voteNumber: entry.voteNumber, votedOn: entry.votedOn, reason },
      ];
      if (!known.has(entry.voteNumber)) {
        return planned('new');
      }
      if (mode.kind === 'full-pass') {
        return planned('full-pass');
      }
      return entry.votedOn >= mode.sinceDate ? planned('since-window') : [];
    })
    // Sorted here rather than trusting the menu's order (mapVoteMenu happens to sort it).
    .toSorted(byVoteNumber);
  const fetchedNumbers = new Set(fetches.map((fetch) => fetch.voteNumber));
  const unavailableNumbers = new Set(unavailable.map((entry) => entry.voteNumber));
  const menuNumbers = new Set(menu.entries.map((entry) => entry.voteNumber));
  const knownNumbers = [...known.keys()];
  const knownMissingFromMenu =
    mode.kind === 'full-pass'
      ? knownNumbers
          .filter((voteNumber) => !menuNumbers.has(voteNumber))
          .toSorted((left, right) => left - right)
      : [];
  const missingNumbers = new Set(knownMissingFromMenu);
  return {
    fetches,
    // A vanished vote is counted once, as removed, never also as skipped.
    skippedKnown: knownNumbers.filter(
      (voteNumber) =>
        !fetchedNumbers.has(voteNumber) &&
        !unavailableNumbers.has(voteNumber) &&
        !missingNumbers.has(voteNumber),
    ).length,
    unavailable: [...unavailableNumbers],
    knownMissingFromMenu,
    keepVoteNumbers:
      mode.kind === 'full-pass' ? [...menuNumbers].toSorted((left, right) => left - right) : null,
  };
}
