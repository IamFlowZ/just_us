import type { SenateVoteMenu } from './map-vote-menu.js';
import { senateInvariantError } from './senate-xml-invariants.js';
import type { SourceDataError } from './support/ingest-errors.js';

/**
 * Most stored live votes one full pass may mark removed. senate.gov withdraws a listed roll call
 * rarely and one at a time; more at once means the menu is truncated or wrong, not that the votes
 * stopped existing. Overridable per run (tests; an operator accepting a deliberate withdrawal).
 */
export const MAX_VANISHED_VOTES_PER_FULL_PASS = 5;

/** How many vanished vote numbers a refusal quotes in its context (the list can run to hundreds). */
const QUOTED_VANISHED_VOTE_NUMBERS = 10;

/** Why a fetched menu is refused: `context.reason` of the 'menu-lost-votes' SourceDataError. */
export const MENU_LOSS_REASONS = [
  /** The menu lists no vote, yet the scope has stored live votes. */
  'empty-menu',
  /** The menu is older than the last successful run's watermark: a stale copy. */
  'stale-menu',
  /** A full pass would mark more stored live votes removed than the threshold allows. */
  'too-many-vanished',
] as const;
/** One of {@link MENU_LOSS_REASONS}. */
export type MenuLossReason = (typeof MENU_LOSS_REASONS)[number];

/** What the guard compares; the session run has all of it before any detail is fetched. */
export interface MenuLossCheck {
  /** SourceDataError key: 'menu 119-2'. */
  readonly key: string;
  /** The fetched (200) menu. */
  readonly menu: SenateVoteMenu;
  /** Live votes stored for the scope (removed votes excluded, as `findKnownSenateVotes` reads them). */
  readonly storedLiveVotes: number;
  /** The plan's `knownMissingFromMenu`: what a full pass would mark removed (empty when incremental). */
  readonly vanishedVoteNumbers: readonly number[];
  /** The menu's Last-Modified, else its Date header (`menuServerTimestamps`); null when neither parsed. */
  readonly menuLastModified: Date | null;
  /**
   * The scope's last successful watermark. It is folded from the menus' Last-Modified and only ever
   * held back from there, never pushed past, so a menu older than it is older than a menu already
   * seen; a held watermark only weakens the check. The one false refusal: a previous menu with no
   * Last-Modified left its Date header as the watermark, and a later Last-Modified predates it
   * (senate.gov always sends Last-Modified; the next menu change clears it).
   */
  readonly previousWatermark: Date | null;
  /** A non-negative integer; normally {@link MAX_VANISHED_VOTES_PER_FULL_PASS}. */
  readonly maxVanishedVotes: number;
}

/**
 * Pure. Refuses a fetched menu the session run must not act on, before any detail is fetched or any
 * vote marked removed. Once marked, a vote is no longer "known", so a 304 run would never re-fetch
 * it: an empty, stale or truncated menu must fail the run (watermark held, no full pass recorded)
 * rather than mark what it merely failed to list. Checked in order:
 * 1. `empty-menu`: no entry while the scope has stored live votes (a session never loses its votes);
 * 2. `stale-menu`: Last-Modified earlier than the previous watermark (an older copy of the menu);
 * 3. `too-many-vanished`: more vanished votes than `maxVanishedVotes` (only a full pass has any).
 * @throws SourceDataError with invariant 'menu-lost-votes' and `context.reason` a {@link MenuLossReason}.
 * @throws RangeError when `maxVanishedVotes` is not a non-negative integer (a programmer error).
 */
export function assertMenuKeepsStoredVotes(check: MenuLossCheck): void {
  if (!Number.isSafeInteger(check.maxVanishedVotes) || check.maxVanishedVotes < 0) {
    throw new RangeError(
      `assertMenuKeepsStoredVotes: maxVanishedVotes must be a non-negative integer, got ${check.maxVanishedVotes}`,
    );
  }
  const refuse = (reason: MenuLossReason, detail: string): SourceDataError =>
    senateInvariantError({
      entity: 'senate-vote-menu',
      key: check.key,
      invariant: 'menu-lost-votes',
      detail: `${detail}; nothing was marked removed`,
      context: {
        reason,
        menuEntries: check.menu.entries.length,
        storedLiveVotes: check.storedLiveVotes,
        vanishedVotes: check.vanishedVoteNumbers.length,
        vanishedVoteNumbers: check.vanishedVoteNumbers.slice(0, QUOTED_VANISHED_VOTE_NUMBERS),
        maxVanishedVotes: check.maxVanishedVotes,
        menuLastModified: check.menuLastModified?.toISOString() ?? null,
        previousWatermark: check.previousWatermark?.toISOString() ?? null,
      },
    });

  if (check.menu.entries.length === 0 && check.storedLiveVotes > 0) {
    throw refuse(
      'empty-menu',
      `the menu lists no vote, yet the scope has ${check.storedLiveVotes} stored live votes`,
    );
  }
  if (
    check.menuLastModified !== null &&
    check.previousWatermark !== null &&
    check.menuLastModified.getTime() < check.previousWatermark.getTime()
  ) {
    throw refuse(
      'stale-menu',
      `the menu was last modified at ${check.menuLastModified.toISOString()}, before the last successful run's watermark ${check.previousWatermark.toISOString()}`,
    );
  }
  if (check.vanishedVoteNumbers.length > check.maxVanishedVotes) {
    throw refuse(
      'too-many-vanished',
      `the menu no longer lists ${check.vanishedVoteNumbers.length} of ${check.storedLiveVotes} stored live votes; a full pass may mark at most ${check.maxVanishedVotes} removed`,
    );
  }
}
