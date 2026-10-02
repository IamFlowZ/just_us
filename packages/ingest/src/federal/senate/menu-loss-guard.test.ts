import { describe, expect, it } from 'vitest';
import { mapVoteMenu, type SenateVoteMenu } from './map-vote-menu.js';
import {
  findMenuLoss,
  isTrustedMenu,
  MAX_VANISHED_VOTES_PER_FULL_PASS,
  MENU_LOSS_OVERRIDES,
  MENU_LOSS_REASONS,
  type MenuLossCheck,
  type MenuLossRefusal,
} from './menu-loss-guard.js';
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
  previousMenuLastModified: MENU_LAST_MODIFIED,
  maxVanishedVotes: MAX_VANISHED_VOTES_PER_FULL_PASS,
  allowStaleMenu: false,
};

/** The refusal of `check`; fails the test when the menu passes. */
function refusalOf(check: MenuLossCheck): MenuLossRefusal {
  const refusal = findMenuLoss(check);
  if (refusal === null) {
    throw new Error('expected a refusal');
  }
  expect(MENU_LOSS_REASONS).toContain(refusal.reason);
  expect(refusal.context['reason']).toBe(refusal.reason);
  expect(refusal.detail.endsWith('; nothing was marked removed')).toBe(true);
  return refusal;
}

/** `count` stored vote numbers the menu no longer lists (1, 2, … — none is on the recorded menu). */
function vanished(count: number): readonly number[] {
  return Array.from({ length: count }, (_, index) => index + 1);
}

describe('findMenuLoss', () => {
  it('passes a menu that lists every stored vote', () => {
    expect(findMenuLoss(HEALTHY)).toBeNull();
  });

  it('defaults to at most five vanished votes per full pass', () => {
    expect(MAX_VANISHED_VOTES_PER_FULL_PASS).toBe(5);
  });

  it.each([1, 2, 5])('lets %i legitimately vanished votes through to be marked', (count) => {
    expect(
      findMenuLoss({
        ...HEALTHY,
        storedLiveVotes: 8 + count,
        vanishedVoteNumbers: vanished(count),
      }),
    ).toBeNull();
  });

  describe('(a) empty menu', () => {
    const empty: SenateVoteMenu = { ...MENU_119_2, entries: [] };

    it('refuses a menu with no entry while the scope has stored live votes', () => {
      expect(refusalOf({ ...HEALTHY, menu: empty, vanishedVoteNumbers: vanished(8) }).reason).toBe(
        'empty-menu',
      );
      // Below the vanish threshold too: a small session cannot be wiped by an empty menu.
      expect(
        refusalOf({ ...HEALTHY, menu: empty, storedLiveVotes: 2, vanishedVoteNumbers: vanished(2) })
          .reason,
      ).toBe('empty-menu');
      // An incremental run (nothing would be marked) still refuses it: the menu is broken.
      expect(refusalOf({ ...HEALTHY, menu: empty, storedLiveVotes: 3 }).reason).toBe('empty-menu');
    });

    it('has no override: neither --allow-stale-menu nor a raised threshold lets it through', () => {
      expect(
        refusalOf({
          ...HEALTHY,
          menu: empty,
          vanishedVoteNumbers: vanished(8),
          allowStaleMenu: true,
          maxVanishedVotes: 1_000,
        }).reason,
      ).toBe('empty-menu');
      expect(MENU_LOSS_OVERRIDES['empty-menu']).toBeNull();
    });

    it('accepts an empty menu for a scope with no stored live votes (a session before its first vote)', () => {
      expect(findMenuLoss({ ...HEALTHY, menu: empty, storedLiveVotes: 0 })).toBeNull();
    });
  });

  describe('(b) stale menu: compared with the last trusted menu, like with like', () => {
    it('refuses a menu last modified before the last trusted menu', () => {
      const refusal = refusalOf({
        ...HEALTHY,
        menuLastModified: new Date(MENU_LAST_MODIFIED.getTime() - 1_000),
      });
      expect(refusal.reason).toBe('stale-menu');
      expect(refusal.context).toMatchObject({
        menuLastModified: '2026-09-24T19:16:58.000Z',
        previousMenuLastModified: '2026-09-24T19:16:59.000Z',
      });
      expect(refusal.detail).toBe(
        'the menu was last modified at 2026-09-24T19:16:58.000Z, before the last trusted menu (2026-09-24T19:16:59.000Z); nothing was marked removed',
      );
    });

    it('accepts the same or a later Last-Modified', () => {
      expect(findMenuLoss({ ...HEALTHY, menuLastModified: MENU_LAST_MODIFIED })).toBeNull();
      expect(
        findMenuLoss({
          ...HEALTHY,
          menuLastModified: new Date(MENU_LAST_MODIFIED.getTime() + 1_000),
        }),
      ).toBeNull();
    });

    it('skips the check without a stored Last-Modified (the first run after migration 0002) or without a header', () => {
      const earlier = new Date(MENU_LAST_MODIFIED.getTime() - 1_000);
      expect(
        findMenuLoss({ ...HEALTHY, menuLastModified: earlier, previousMenuLastModified: null }),
      ).toBeNull();
      expect(findMenuLoss({ ...HEALTHY, menuLastModified: null })).toBeNull();
      // The other checks still apply without a stored value.
      expect(
        refusalOf({
          ...HEALTHY,
          previousMenuLastModified: null,
          menu: { ...MENU_119_2, entries: [] },
        }).reason,
      ).toBe('empty-menu');
    });

    it('--allow-stale-menu skips it for one run', () => {
      expect(
        findMenuLoss({
          ...HEALTHY,
          menuLastModified: new Date('2026-01-01T00:00:00Z'),
          allowStaleMenu: true,
        }),
      ).toBeNull();
      expect(MENU_LOSS_OVERRIDES['stale-menu']).toBe('--allow-stale-menu');
    });
  });

  describe('(c) too many vanished votes', () => {
    it('refuses a full pass that would mark more than the threshold', () => {
      const refusal = refusalOf({
        ...HEALTHY,
        storedLiveVotes: 14,
        vanishedVoteNumbers: vanished(6),
      });
      expect(refusal.reason).toBe('too-many-vanished');
      expect(refusal.context).toMatchObject({
        menuEntries: 8,
        storedLiveVotes: 14,
        vanishedVotes: 6,
        vanishedVoteNumbers: [1, 2, 3, 4, 5, 6],
        maxVanishedVotes: 5,
      });
      expect(refusal.detail).toBe(
        'the menu no longer lists 6 of 14 stored live votes; a full pass may mark at most 5 removed; nothing was marked removed',
      );
    });

    it('quotes at most ten vanished vote numbers, and counts them all', () => {
      const refusal = refusalOf({
        ...HEALTHY,
        storedLiveVotes: 908,
        vanishedVoteNumbers: vanished(900),
      });
      expect(refusal.context).toMatchObject({
        vanishedVotes: 900,
        vanishedVoteNumbers: vanished(10),
      });
    });

    it('follows a raised or lowered threshold (--max-vanished)', () => {
      expect(
        refusalOf({ ...HEALTHY, vanishedVoteNumbers: vanished(1), maxVanishedVotes: 0 }).reason,
      ).toBe('too-many-vanished');
      expect(
        findMenuLoss({ ...HEALTHY, vanishedVoteNumbers: vanished(6), maxVanishedVotes: 6 }),
      ).toBeNull();
      expect(MENU_LOSS_OVERRIDES['too-many-vanished']).toBe('--max-vanished <n>');
    });
  });

  it('checks emptiness first, then freshness, then the vanish count', () => {
    const everythingWrong: MenuLossCheck = {
      ...HEALTHY,
      menu: { ...MENU_119_2, entries: [] },
      vanishedVoteNumbers: vanished(8),
      menuLastModified: new Date('2026-01-01T00:00:00Z'),
    };
    expect(refusalOf(everythingWrong).reason).toBe('empty-menu');
    expect(refusalOf({ ...everythingWrong, menu: MENU_119_2 }).reason).toBe('stale-menu');
    expect(refusalOf({ ...everythingWrong, menu: MENU_119_2, menuLastModified: null }).reason).toBe(
      'too-many-vanished',
    );
    expect(refusalOf({ ...everythingWrong, menu: MENU_119_2, allowStaleMenu: true }).reason).toBe(
      'too-many-vanished',
    );
  });

  it.each([-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY])(
    'rejects a threshold of %d as a programmer error',
    (maxVanishedVotes) => {
      expect(() => findMenuLoss({ ...HEALTHY, maxVanishedVotes })).toThrow(RangeError);
    },
  );
});

describe('isTrustedMenu', () => {
  it('trusts an accepted menu and one refused only for too many vanished votes', () => {
    expect(isTrustedMenu(null)).toBe(true);
    const tooMany = findMenuLoss({ ...HEALTHY, vanishedVoteNumbers: vanished(6) });
    expect(isTrustedMenu(tooMany)).toBe(true);
  });

  it('distrusts an empty or a stale menu: they may not weaken the next comparison', () => {
    expect(isTrustedMenu(findMenuLoss({ ...HEALTHY, menu: { ...MENU_119_2, entries: [] } }))).toBe(
      false,
    );
    expect(
      isTrustedMenu(
        findMenuLoss({ ...HEALTHY, menuLastModified: new Date('2026-01-01T00:00:00Z') }),
      ),
    ).toBe(false);
  });
});
