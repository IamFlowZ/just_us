/**
 * The menu-loss guard (M1-05 §4.2, M1-08 P5): before a fetched senate.gov vote menu may drive a full
 * pass (which marks the stored votes it no longer lists removed), it must not be empty, older than
 * the last trusted menu, or missing too many stored votes. A refusal is a typed result, not a throw:
 * the session falls back to a non-marking incremental plan and records one failed item. Pure.
 */
import type { SenateVoteMenu } from './map-vote-menu.js';

/**
 * Most stored live votes one full pass may mark removed. senate.gov withdraws a listed roll call
 * rarely and one at a time; more at once means the menu is truncated or wrong, not that the votes
 * stopped existing. Raised for one run by `--max-vanished <n>` (an operator accepting a deliberate
 * mass withdrawal).
 */
export const MAX_VANISHED_VOTES_PER_FULL_PASS = 5;

/** How many vanished vote numbers a refusal quotes in its context (the list can run to hundreds). */
const QUOTED_VANISHED_VOTE_NUMBERS = 10;

/** Why a fetched menu may not drive a full pass. */
export const MENU_LOSS_REASONS = [
  /** The menu lists no vote, yet the scope has stored live votes. */
  'empty-menu',
  /** The menu's Last-Modified is earlier than the last trusted menu's: a stale copy. */
  'stale-menu',
  /** A full pass would mark more stored live votes removed than the threshold allows. */
  'too-many-vanished',
] as const;
/** One of {@link MENU_LOSS_REASONS}. */
export type MenuLossReason = (typeof MENU_LOSS_REASONS)[number];

/** The CLI flag that overrides each refusal for one run; `empty-menu` has none (never legitimate). */
export const MENU_LOSS_OVERRIDES = {
  'empty-menu': null,
  'stale-menu': '--allow-stale-menu',
  'too-many-vanished': '--max-vanished <n>',
} as const satisfies Readonly<Record<MenuLossReason, string | null>>;

/** What the guard compares; the session has all of it before any detail is fetched. */
export interface MenuLossCheck {
  /** 'menu 119-2'. */
  readonly key: string;
  /** The fetched (200) menu. */
  readonly menu: SenateVoteMenu;
  /** Live votes stored for the scope (removed votes excluded, as `findKnownSenateVotes` reads them). */
  readonly storedLiveVotes: number;
  /** The plan's knownMissingFromMenu: what a full pass would mark removed (empty when incremental). */
  readonly vanishedVoteNumbers: readonly number[];
  /** This menu's Last-Modified header (never the Date header); null when absent. */
  readonly menuLastModified: Date | null;
  /** The last trusted menu's Last-Modified (lastSuccessfulSourceModifiedAt); null skips the stale check. */
  readonly previousMenuLastModified: Date | null;
  /** A non-negative integer; normally MAX_VANISHED_VOTES_PER_FULL_PASS, raised by --max-vanished. */
  readonly maxVanishedVotes: number;
  /** --allow-stale-menu: skip the stale check for this run. */
  readonly allowStaleMenu: boolean;
}

/** Why a fetched menu may not drive a full pass. */
export interface MenuLossRefusal {
  readonly reason: MenuLossReason;
  /** Log-safe sentence ending '; nothing was marked removed'. */
  readonly detail: string;
  /** Counts, the first 10 vanished numbers, both instants and the threshold, for the log. */
  readonly context: Readonly<Record<string, unknown>>;
}

/**
 * Pure. Refuses a fetched menu the session must not act on, before any detail is fetched or any
 * vote marked removed. Once marked, a vote is no longer "known", so a 304 run would never re-fetch
 * it: an empty, stale or truncated menu must mark nothing. Checked in order:
 * 1. `empty-menu`: no entry while the scope has stored live votes (a session never loses its votes);
 * 2. `stale-menu`: Last-Modified earlier than the last trusted menu's (skipped with
 *    `allowStaleMenu`, or when either instant is unknown);
 * 3. `too-many-vanished`: more vanished votes than `maxVanishedVotes` (only a full pass has any).
 * @throws RangeError when `maxVanishedVotes` is not a non-negative integer (a programmer error).
 */
export function findMenuLoss(check: MenuLossCheck): MenuLossRefusal | null {
  if (!Number.isSafeInteger(check.maxVanishedVotes) || check.maxVanishedVotes < 0) {
    throw new RangeError(
      `findMenuLoss: maxVanishedVotes must be a non-negative integer, got ${check.maxVanishedVotes}`,
    );
  }
  const refuse = (reason: MenuLossReason, detail: string): MenuLossRefusal => ({
    reason,
    detail: `${detail}; nothing was marked removed`,
    context: {
      reason,
      menuEntries: check.menu.entries.length,
      storedLiveVotes: check.storedLiveVotes,
      vanishedVotes: check.vanishedVoteNumbers.length,
      vanishedVoteNumbers: check.vanishedVoteNumbers.slice(0, QUOTED_VANISHED_VOTE_NUMBERS),
      maxVanishedVotes: check.maxVanishedVotes,
      menuLastModified: check.menuLastModified?.toISOString() ?? null,
      previousMenuLastModified: check.previousMenuLastModified?.toISOString() ?? null,
    },
  });

  if (check.menu.entries.length === 0 && check.storedLiveVotes > 0) {
    return refuse(
      'empty-menu',
      `the menu lists no vote, yet the scope has ${check.storedLiveVotes} stored live votes`,
    );
  }
  if (
    !check.allowStaleMenu &&
    check.menuLastModified !== null &&
    check.previousMenuLastModified !== null &&
    check.menuLastModified.getTime() < check.previousMenuLastModified.getTime()
  ) {
    return refuse(
      'stale-menu',
      `the menu was last modified at ${check.menuLastModified.toISOString()}, before the last trusted menu (${check.previousMenuLastModified.toISOString()})`,
    );
  }
  if (check.vanishedVoteNumbers.length > check.maxVanishedVotes) {
    return refuse(
      'too-many-vanished',
      `the menu no longer lists ${check.vanishedVoteNumbers.length} of ${check.storedLiveVotes} stored live votes; a full pass may mark at most ${check.maxVanishedVotes} removed`,
    );
  }
  return null;
}

/**
 * Whether a fetched menu's timestamps may advance the watermark and the stored Last-Modified: an
 * empty or stale menu may not (it could weaken the next comparison); a menu refused only for too many
 * vanished votes is genuine and newer, so its timestamps count although it marks nothing.
 */
export function isTrustedMenu(refusal: MenuLossRefusal | null): boolean {
  return refusal === null || refusal.reason === 'too-many-vanished';
}
