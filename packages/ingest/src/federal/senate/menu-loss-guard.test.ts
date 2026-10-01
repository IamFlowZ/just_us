import { describe, expect, it } from 'vitest';
import { mapVoteMenu, type SenateVoteMenu } from './map-vote-menu.js';
import {
  assertMenuKeepsStoredVotes,
  MAX_VANISHED_VOTES_PER_FULL_PASS,
  MENU_LOSS_REASONS,
  type MenuLossCheck,
} from './menu-loss-guard.js';
import { SourceDataError } from './support/ingest-errors.js';
import { fixtureMenu } from './testing/fixture-votes.js';

const MENU_119_2: SenateVoteMenu = mapVoteMenu(fixtureMenu(119, 2), { congress: 119, session: 2 });
/** Last-Modified of the recorded 119-2 menu. */
const MENU_LAST_MODIFIED = new Date('2026-09-24T19:16:59Z');

/** A trustworthy full-pass check over the recorded menu: 8 stored votes, all listed. */
const HEALTHY: MenuLossCheck = {
  key: 'menu 119-2',
  menu: MENU_119_2,
  storedLiveVotes: 8,
  vanishedVoteNumbers: [],
  menuLastModified: MENU_LAST_MODIFIED,
  previousWatermark: MENU_LAST_MODIFIED,
  maxVanishedVotes: MAX_VANISHED_VOTES_PER_FULL_PASS,
};

/** The refusal `run` throws; fails the test when it throws nothing or something else. */
function refusalOf(run: () => void): SourceDataError {
  try {
    run();
  } catch (error) {
    if (error instanceof SourceDataError) {
      return error;
    }
    throw error;
  }
  throw new Error('expected a SourceDataError');
}

/** `context.reason` of the refusal, after checking it is a 'menu-lost-votes' refusal of the menu. */
function reasonOf(check: MenuLossCheck): unknown {
  const refusal = refusalOf(() => assertMenuKeepsStoredVotes(check));
  expect(refusal).toMatchObject({
    invariant: 'menu-lost-votes',
    entity: 'senate-vote-menu',
    key: 'menu 119-2',
  });
  const { reason } = refusal.context;
  expect(MENU_LOSS_REASONS).toContain(reason);
  return reason;
}

/** `count` stored vote numbers the menu no longer lists (1, 2, … — none is on the recorded menu). */
function vanished(count: number): readonly number[] {
  return Array.from({ length: count }, (_, index) => index + 1);
}

describe('assertMenuKeepsStoredVotes', () => {
  it('passes a menu that lists every stored vote', () => {
    expect(() => assertMenuKeepsStoredVotes(HEALTHY)).not.toThrow();
  });

  it('defaults to at most five vanished votes per full pass', () => {
    expect(MAX_VANISHED_VOTES_PER_FULL_PASS).toBe(5);
  });

  it.each([1, 2, 5])('lets %i legitimately vanished votes through to be marked', (count) => {
    expect(() =>
      assertMenuKeepsStoredVotes({
        ...HEALTHY,
        storedLiveVotes: 8 + count,
        vanishedVoteNumbers: vanished(count),
      }),
    ).not.toThrow();
  });

  describe('(a) empty menu', () => {
    const empty: SenateVoteMenu = { ...MENU_119_2, entries: [] };

    it('refuses a menu with no entry while the scope has stored live votes', () => {
      expect(reasonOf({ ...HEALTHY, menu: empty, vanishedVoteNumbers: vanished(8) })).toBe(
        'empty-menu',
      );
      // Below the vanish threshold too: a small session cannot be wiped by an empty menu.
      expect(
        reasonOf({ ...HEALTHY, menu: empty, storedLiveVotes: 2, vanishedVoteNumbers: vanished(2) }),
      ).toBe('empty-menu');
      // An incremental run (nothing would be marked) still refuses it: the menu is broken.
      expect(reasonOf({ ...HEALTHY, menu: empty, storedLiveVotes: 3 })).toBe('empty-menu');
    });

    it('accepts an empty menu for a scope with no stored live votes (a session before its first vote)', () => {
      expect(() =>
        assertMenuKeepsStoredVotes({ ...HEALTHY, menu: empty, storedLiveVotes: 0 }),
      ).not.toThrow();
    });
  });

  describe('(b) stale menu', () => {
    it('refuses a menu last modified before the previous watermark', () => {
      const refusal = refusalOf(() =>
        assertMenuKeepsStoredVotes({
          ...HEALTHY,
          menuLastModified: new Date(MENU_LAST_MODIFIED.getTime() - 1_000),
        }),
      );
      expect(refusal.context).toMatchObject({
        reason: 'stale-menu',
        menuLastModified: '2026-09-24T19:16:58.000Z',
        previousWatermark: '2026-09-24T19:16:59.000Z',
      });
      expect(refusal.message).toContain('nothing was marked removed');
    });

    it('accepts the same or a later Last-Modified', () => {
      expect(() =>
        assertMenuKeepsStoredVotes({ ...HEALTHY, menuLastModified: MENU_LAST_MODIFIED }),
      ).not.toThrow();
      expect(() =>
        assertMenuKeepsStoredVotes({
          ...HEALTHY,
          menuLastModified: new Date(MENU_LAST_MODIFIED.getTime() + 1_000),
        }),
      ).not.toThrow();
    });

    it('cannot judge freshness without both timestamps (first run, or no usable header)', () => {
      const earlier = new Date(MENU_LAST_MODIFIED.getTime() - 1_000);
      expect(() =>
        assertMenuKeepsStoredVotes({
          ...HEALTHY,
          menuLastModified: earlier,
          previousWatermark: null,
        }),
      ).not.toThrow();
      expect(() =>
        assertMenuKeepsStoredVotes({ ...HEALTHY, menuLastModified: null }),
      ).not.toThrow();
    });
  });

  describe('(c) too many vanished votes', () => {
    it('refuses a full pass that would mark more than the threshold', () => {
      const refusal = refusalOf(() =>
        assertMenuKeepsStoredVotes({
          ...HEALTHY,
          storedLiveVotes: 14,
          vanishedVoteNumbers: vanished(6),
        }),
      );
      expect(refusal.context).toMatchObject({
        reason: 'too-many-vanished',
        menuEntries: 8,
        storedLiveVotes: 14,
        vanishedVotes: 6,
        vanishedVoteNumbers: [1, 2, 3, 4, 5, 6],
        maxVanishedVotes: 5,
      });
      expect(refusal.message).toBe(
        'senate.gov senate-vote-menu menu 119-2: menu-lost-votes: the menu no longer lists 6 of 14 stored live votes; a full pass may mark at most 5 removed; nothing was marked removed',
      );
    });

    it('quotes at most ten vanished vote numbers, and counts them all', () => {
      const refusal = refusalOf(() =>
        assertMenuKeepsStoredVotes({
          ...HEALTHY,
          storedLiveVotes: 908,
          vanishedVoteNumbers: vanished(900),
        }),
      );
      expect(refusal.context).toMatchObject({
        vanishedVotes: 900,
        vanishedVoteNumbers: vanished(10),
      });
    });

    it('follows an overridden threshold', () => {
      expect(reasonOf({ ...HEALTHY, vanishedVoteNumbers: vanished(1), maxVanishedVotes: 0 })).toBe(
        'too-many-vanished',
      );
      expect(() =>
        assertMenuKeepsStoredVotes({
          ...HEALTHY,
          vanishedVoteNumbers: vanished(6),
          maxVanishedVotes: 6,
        }),
      ).not.toThrow();
    });
  });

  it('checks emptiness first, then freshness, then the vanish count', () => {
    const everythingWrong: MenuLossCheck = {
      ...HEALTHY,
      menu: { ...MENU_119_2, entries: [] },
      vanishedVoteNumbers: vanished(8),
      menuLastModified: new Date('2026-01-01T00:00:00Z'),
    };
    expect(reasonOf(everythingWrong)).toBe('empty-menu');
    expect(reasonOf({ ...everythingWrong, menu: MENU_119_2 })).toBe('stale-menu');
    expect(reasonOf({ ...everythingWrong, menu: MENU_119_2, menuLastModified: null })).toBe(
      'too-many-vanished',
    );
  });

  it.each([-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY])(
    'rejects a threshold of %d as a programmer error',
    (maxVanishedVotes) => {
      expect(() => assertMenuKeepsStoredVotes({ ...HEALTHY, maxVanishedVotes })).toThrow(
        RangeError,
      );
    },
  );
});
