import { describe, expect, it } from 'vitest';
import { mapVoteMenu, type SenateVoteMenu } from './map-vote-menu.js';
import { type KnownSenateVote, planVoteFetches } from './plan-vote-fetches.js';
import { fixtureMenu } from './testing/fixture-votes.js';

const MENU_119_2: SenateVoteMenu = mapVoteMenu(fixtureMenu(119, 2), { congress: 119, session: 2 });
const MENU_116_2: SenateVoteMenu = mapVoteMenu(fixtureMenu(116, 2), { congress: 116, session: 2 });

function knownFrom(
  menu: SenateVoteMenu,
  numbers: readonly number[],
): ReadonlyMap<number, KnownSenateVote> {
  return new Map(
    menu.entries
      .filter((entry) => numbers.includes(entry.voteNumber))
      .map((entry) => [
        entry.voteNumber,
        { voteNumber: entry.voteNumber, votedOn: entry.votedOn, contentSha256: 'stored' },
      ]),
  );
}

describe('planVoteFetches with a menu', () => {
  it('fetches every entry on a first full pass', () => {
    const plan = planVoteFetches(MENU_119_2, new Map(), { kind: 'full-pass' });
    expect(plan.fetches.map((fetch) => [fetch.voteNumber, fetch.reason])).toEqual(
      [9, 50, 73, 225, 228, 241, 242, 244].map((voteNumber) => [voteNumber, 'new']),
    );
    expect(plan.skippedKnown).toBe(0);
    expect(plan.knownMissingFromMenu).toEqual([]);
    expect(plan.keepVoteNumbers).toEqual([9, 50, 73, 225, 228, 241, 242, 244]);
  });

  it('re-fetches known votes on a full pass; a known vote gone from the menu is to be removed, not skipped', () => {
    const known = new Map([
      ...knownFrom(MENU_119_2, [9, 50, 73, 225, 228, 241, 242]),
      [5, { voteNumber: 5, votedOn: '2026-01-08', contentSha256: 'stored' }],
    ]);
    const plan = planVoteFetches(MENU_119_2, known, { kind: 'full-pass' });
    expect(plan.fetches.map((fetch) => [fetch.voteNumber, fetch.reason])).toEqual([
      [9, 'full-pass'],
      [50, 'full-pass'],
      [73, 'full-pass'],
      [225, 'full-pass'],
      [228, 'full-pass'],
      [241, 'full-pass'],
      [242, 'full-pass'],
      [244, 'new'],
    ]);
    expect(plan.knownMissingFromMenu).toEqual([5]);
    expect(plan.skippedKnown).toBe(0);
    expect(plan.keepVoteNumbers).toEqual([9, 50, 73, 225, 228, 241, 242, 244]);
  });

  it('incremental: new numbers plus the since window, each listed once and ascending', () => {
    const known = knownFrom(MENU_119_2, [9, 50, 73, 225, 228, 241, 244]);
    const plan = planVoteFetches(MENU_119_2, known, {
      kind: 'incremental',
      sinceDate: '2026-09-23',
    });
    expect(plan.fetches).toEqual([
      { voteNumber: 241, votedOn: '2026-09-23', reason: 'since-window' },
      { voteNumber: 242, votedOn: '2026-09-24', reason: 'new' },
      { voteNumber: 244, votedOn: '2026-09-24', reason: 'since-window' },
    ]);
    expect(plan.skippedKnown).toBe(5);
    expect(plan.knownMissingFromMenu).toEqual([]);
    expect(plan.keepVoteNumbers).toBeNull();
  });

  it('incremental: a known vote gone from a 200 menu is skipped, never marked (removal is full pass only)', () => {
    const known = new Map([
      ...knownFrom(MENU_119_2, [9]),
      [5, { voteNumber: 5, votedOn: '2026-01-08', contentSha256: 'stored' }],
    ]);
    const plan = planVoteFetches(MENU_119_2, known, {
      kind: 'incremental',
      sinceDate: '2026-09-25',
    });
    expect(plan.knownMissingFromMenu).toEqual([]);
    expect(plan.keepVoteNumbers).toBeNull();
    expect(plan.skippedKnown).toBe(2);
  });

  it('lists fetches ascending even when the menu is not, across reasons', () => {
    const [first, second] = MENU_119_2.entries;
    if (first === undefined || second === undefined) {
      throw new Error('the recorded 119-2 menu has at least two entries');
    }
    const reversed: SenateVoteMenu = { ...MENU_119_2, entries: [second, first] };
    const plan = planVoteFetches(reversed, knownFrom(MENU_119_2, [second.voteNumber]), {
      kind: 'full-pass',
    });
    expect(plan.fetches.map((fetch) => [fetch.voteNumber, fetch.reason])).toEqual([
      [first.voteNumber, 'new'],
      [second.voteNumber, 'full-pass'],
    ]);
  });

  it('incremental: an old new number is still fetched', () => {
    const known = knownFrom(MENU_119_2, [50, 73, 225, 228, 241, 242, 244]);
    const plan = planVoteFetches(MENU_119_2, known, {
      kind: 'incremental',
      sinceDate: '2026-09-25',
    });
    expect(plan.fetches).toEqual([{ voteNumber: 9, votedOn: '2026-01-14', reason: 'new' }]);
    expect(plan.skippedKnown).toBe(7);
  });

  it('never fetches a secret-session entry, even on a full pass', () => {
    const plan = planVoteFetches(MENU_116_2, new Map(), { kind: 'full-pass' });
    expect(plan.fetches.map((fetch) => fetch.voteNumber)).toEqual([1, 288, 289, 290, 291, 292]);
    expect(plan.unavailable).toEqual([216]);
  });

  it('keeps a stored secret-session vote on a full pass: it is listed, so it has not vanished', () => {
    const plan = planVoteFetches(MENU_116_2, knownFrom(MENU_116_2, [216, 292]), {
      kind: 'full-pass',
    });
    expect(plan.keepVoteNumbers).toEqual([1, 216, 288, 289, 290, 291, 292]);
    expect(plan.knownMissingFromMenu).toEqual([]);
    expect(plan.fetches.map((fetch) => fetch.voteNumber)).not.toContain(216);
  });
});

describe('planVoteFetches after a 304', () => {
  it('re-reads known votes in the window from the database', () => {
    const known = knownFrom(MENU_119_2, [9, 241, 242, 244]);
    const plan = planVoteFetches(null, known, { kind: 'incremental', sinceDate: '2026-09-24' });
    expect(plan.fetches).toEqual([
      { voteNumber: 242, votedOn: '2026-09-24', reason: 'since-window' },
      { voteNumber: 244, votedOn: '2026-09-24', reason: 'since-window' },
    ]);
    expect(plan.skippedKnown).toBe(2);
    expect(plan.unavailable).toEqual([]);
    expect(plan.knownMissingFromMenu).toEqual([]);
    expect(plan.keepVoteNumbers).toBeNull();
  });

  it('refuses a full pass without a menu (programmer error)', () => {
    expect(() => planVoteFetches(null, new Map(), { kind: 'full-pass' })).toThrow(/needs the menu/);
  });
});
