/**
 * Independent acceptance tests for `planVoteFetches` (design §3.7): the "incremental" acceptance
 * criterion (new vote numbers fetched, periodic full pass compares content_sha256) and the
 * attack-list item "secret-session entries are never fetched, even on a full pass." Derived from
 * the design's pure contract, independent of plan-vote-fetches.test.ts.
 */
import { describe, expect, it } from 'vitest';
import type { SenateVoteMenu, SenateVoteMenuEntry } from './map-vote-menu.js';
import { type KnownSenateVote, planVoteFetches } from './plan-vote-fetches.js';

function entry(
  overrides: Partial<SenateVoteMenuEntry> & { readonly voteNumber: number },
): SenateVoteMenuEntry {
  return {
    votedOn: '2026-09-20',
    isEnBloc: false,
    dataAvailable: true,
    matters: [{ issue: 'S. 1', question: 'On Passage of the Bill', result: 'Passed' }],
    yeas: 60,
    nays: 40,
    title: 'A bill',
    ...overrides,
  };
}

function menu(entries: readonly SenateVoteMenuEntry[]): SenateVoteMenu {
  return { congress: 119, session: 2, sessionYear: 2026, entries };
}

function known(
  voteNumber: number,
  votedOn: string,
  contentSha256: string | null = 'hash',
): readonly [number, KnownSenateVote] {
  return [voteNumber, { voteNumber, votedOn, contentSha256 }];
}

describe('planVoteFetches: incremental mode', () => {
  it('a menu entry absent from `known` is planned as new', () => {
    const plan = planVoteFetches(
      menu([entry({ voteNumber: 5, votedOn: '2026-09-25' })]),
      new Map(),
      {
        kind: 'incremental',
        sinceDate: '2026-09-01',
      },
    );
    expect(plan.fetches).toEqual([{ voteNumber: 5, votedOn: '2026-09-25', reason: 'new' }]);
  });

  it('a known vote inside the since-window is re-fetched, one outside it is not', () => {
    const plan = planVoteFetches(
      menu([
        entry({ voteNumber: 1, votedOn: '2026-09-10' }),
        entry({ voteNumber: 2, votedOn: '2026-09-01' }),
      ]),
      new Map([known(1, '2026-09-10'), known(2, '2026-09-01')]),
      { kind: 'incremental', sinceDate: '2026-09-05' },
    );
    expect(plan.fetches).toEqual([
      { voteNumber: 1, votedOn: '2026-09-10', reason: 'since-window' },
    ]);
    expect(plan.skippedKnown).toBe(1);
  });

  it("'new' wins over 'since-window': a vote both new and inside the window is listed once", () => {
    const plan = planVoteFetches(
      menu([entry({ voteNumber: 3, votedOn: '2026-09-10' })]),
      new Map(),
      { kind: 'incremental', sinceDate: '2026-09-01' },
    );
    expect(plan.fetches).toHaveLength(1);
    expect(plan.fetches[0]?.reason).toBe('new');
  });

  it('a 304 (menu === null): the window comes from `known` alone, and nothing is ever "new"', () => {
    const plan = planVoteFetches(null, new Map([known(1, '2026-09-10'), known(2, '2026-08-01')]), {
      kind: 'incremental',
      sinceDate: '2026-09-05',
    });
    expect(plan.fetches).toEqual([
      { voteNumber: 1, votedOn: '2026-09-10', reason: 'since-window' },
    ]);
    expect(plan.skippedKnown).toBe(1);
    expect(plan.knownMissingFromMenu).toEqual([]);
  });

  // DEFECT (minor): `VoteFetchPlan.fetches`'s own doc comment promises "Ascending voteNumber,
  // each at most once", stated as a property of the plan, not of its inputs. The null-menu branch
  // enforces this itself with an explicit `.toSorted(...)`, but this branch does not: it silently
  // trusts `menu.entries` to already be ascending, which only holds because the sole production
  // caller passes `mapVoteMenu`'s output. Never observable in production today, but the function
  // does not independently uphold its documented contract. See the hand-back for the repro.
  it('fetches are ascending by vote number regardless of menu or known order', () => {
    const plan = planVoteFetches(
      menu([
        entry({ voteNumber: 30, votedOn: '2026-09-10' }),
        entry({ voteNumber: 5, votedOn: '2026-09-10' }),
      ]),
      new Map(),
      { kind: 'incremental', sinceDate: '2026-09-01' },
    );
    expect(plan.fetches.map((fetch) => fetch.voteNumber)).toEqual([5, 30]);
  });
});

describe('planVoteFetches: full pass', () => {
  it('every menu entry is planned, including ones already known (for hash comparison)', () => {
    const plan = planVoteFetches(
      menu([
        entry({ voteNumber: 1, votedOn: '2026-09-10' }),
        entry({ voteNumber: 2, votedOn: '2026-09-11' }),
      ]),
      new Map([known(1, '2026-09-10')]),
      { kind: 'full-pass' },
    );
    expect(plan.fetches.map((fetch) => [fetch.voteNumber, fetch.reason])).toEqual([
      [1, 'full-pass'],
      [2, 'new'],
    ]);
  });

  it('a known vote gone from the menu is reported, never silently dropped or auto-removed', () => {
    const plan = planVoteFetches(
      menu([entry({ voteNumber: 1, votedOn: '2026-09-10' })]),
      new Map([known(1, '2026-09-10'), known(2, '2026-08-01')]),
      { kind: 'full-pass' },
    );
    expect(plan.knownMissingFromMenu).toEqual([2]);
  });

  it('a full pass with menu === null is a programmer error (it must fetch the menu unconditionally)', () => {
    expect(() => planVoteFetches(null, new Map(), { kind: 'full-pass' })).toThrow();
  });

  it('knownMissingFromMenu is only computed on a full pass, not incrementally', () => {
    const plan = planVoteFetches(menu([]), new Map([known(9, '2026-01-01')]), {
      kind: 'incremental',
      sinceDate: '2020-01-01',
    });
    expect(plan.knownMissingFromMenu).toEqual([]);
  });
});

describe('planVoteFetches: attack — secret-session (data_available="no") entries', () => {
  it('an unavailable entry is never fetched on an incremental pass, even though it is "new"', () => {
    const plan = planVoteFetches(
      menu([entry({ voteNumber: 216, votedOn: '2026-10-23', dataAvailable: false, matters: [] })]),
      new Map(),
      { kind: 'incremental', sinceDate: '2020-01-01' },
    );
    expect(plan.fetches).toEqual([]);
    expect(plan.unavailable).toEqual([216]);
  });

  it('an unavailable entry is never fetched on a full pass either', () => {
    const plan = planVoteFetches(
      menu([
        entry({ voteNumber: 216, votedOn: '2026-10-23', dataAvailable: false, matters: [] }),
        entry({ voteNumber: 217, votedOn: '2026-10-24' }),
      ]),
      new Map(),
      { kind: 'full-pass' },
    );
    expect(plan.fetches.map((fetch) => fetch.voteNumber)).toEqual([217]);
    expect(plan.unavailable).toEqual([216]);
  });

  it('an unavailable entry counts toward neither skippedKnown nor knownMissingFromMenu', () => {
    const plan = planVoteFetches(
      menu([entry({ voteNumber: 216, votedOn: '2026-10-23', dataAvailable: false, matters: [] })]),
      new Map([known(216, '2026-10-23')]),
      { kind: 'full-pass' },
    );
    // 216 is both "known" and "unavailable"; it must be counted once, as unavailable, and never
    // reported as vanished (it is still right there in the menu, just without data).
    expect(plan.unavailable).toEqual([216]);
    expect(plan.knownMissingFromMenu).toEqual([]);
    expect(plan.skippedKnown).toBe(0);
  });
});
