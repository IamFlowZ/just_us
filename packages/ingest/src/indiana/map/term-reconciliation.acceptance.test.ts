/**
 * Acceptance tests for the pure term-reconciliation plan behind AC2 and the implementer's attack-list
 * question "does a re-elected member get one continuous term, or a new row?" (design §4.2 step 5:
 * "Re-elected and hold-over members keep one open term across an election, because a term row here
 * is continuous service in one seat").
 */
import { describe, expect, it } from 'vitest';
import type { ObservationWindow } from './term-dates.js';
import {
  type ObservedSeat,
  planTermReconciliation,
  type StoredOpenTerm,
} from './term-reconciliation.js';

const TURNOVER_WINDOW: ObservationWindow = {
  previousObservedOn: '2026-10-30',
  observedOn: '2026-11-12',
  latestStartedSessionStartOn: '2025-11-18',
};

describe('planTermReconciliation (attack list: re-election vs. turnover)', () => {
  it('a member re-elected to the SAME district keeps one continuous term row (unchanged, no close/open)', () => {
    const seats: readonly ObservedSeat[] = [
      { legislatorId: 'L1', districtId: 'D-46', chamber: 'senate', party: 'Democratic' },
    ];
    const openTerms: readonly StoredOpenTerm[] = [
      {
        id: 'T1',
        legislatorId: 'L1',
        districtId: 'D-46',
        startOn: '2025-11-18',
        party: 'Democratic',
      },
    ];
    const plan = planTermReconciliation(seats, openTerms, TURNOVER_WINDOW);

    expect(plan.closes).toEqual([]);
    expect(plan.opens).toEqual([]);
    expect(plan.partyUpdates).toEqual([]);
    expect(plan.unchanged).toBe(1);
  });

  it('turnover to a DIFFERENT person in the same seat: the incoming winner opens a new term row', () => {
    // The departing incumbent is not in `seats` at all here (they were not re-observed); that half
    // of turnover is the loadPeople deactivation sweep, not planTermReconciliation. This case is the
    // new winner, who has no open term anywhere yet.
    const seats: readonly ObservedSeat[] = [
      { legislatorId: 'L2', districtId: 'D-46', chamber: 'senate', party: 'Republican' },
    ];
    const plan = planTermReconciliation(seats, [], TURNOVER_WINDOW);

    expect(plan.opens).toHaveLength(1);
    expect(plan.opens[0]?.legislatorId).toBe('L2');
    expect(plan.opens[0]?.districtId).toBe('D-46');
    expect(plan.opens[0]?.start).toEqual({ date: '2026-11-04', basis: 'general-election' });
    expect(plan.closes).toEqual([]);
    expect(plan.unchanged).toBe(0);
  });

  it('a legislator who moves district or chamber: the old seat closes and a new one opens (two rows)', () => {
    const seats: readonly ObservedSeat[] = [
      { legislatorId: 'L3', districtId: 'D-HD-07', chamber: 'house', party: 'Democratic' },
    ];
    const openTerms: readonly StoredOpenTerm[] = [
      {
        id: 'T-old',
        legislatorId: 'L3',
        districtId: 'D-SD-04',
        startOn: '2025-11-18',
        party: 'Democratic',
      },
    ];
    const plan = planTermReconciliation(seats, openTerms, TURNOVER_WINDOW);

    expect(plan.closes).toEqual([
      { termId: 'T-old', end: { date: '2026-11-03', basis: 'general-election' } },
    ]);
    expect(plan.opens).toHaveLength(1);
    expect(plan.opens[0]).toMatchObject({ legislatorId: 'L3', districtId: 'D-HD-07' });
    expect(plan.unchanged).toBe(0);
  });

  it('a party switch in the SAME district updates the open term in place rather than closing it', () => {
    const seats: readonly ObservedSeat[] = [
      { legislatorId: 'L4', districtId: 'D-46', chamber: 'senate', party: 'Independent' },
    ];
    const openTerms: readonly StoredOpenTerm[] = [
      {
        id: 'T4',
        legislatorId: 'L4',
        districtId: 'D-46',
        startOn: '2025-11-18',
        party: 'Democratic',
      },
    ];
    const plan = planTermReconciliation(seats, openTerms, TURNOVER_WINDOW);

    expect(plan.closes).toEqual([]);
    expect(plan.opens).toEqual([]);
    expect(plan.partyUpdates).toEqual([{ termId: 'T4', party: 'Independent' }]);
  });

  it('a legislator holding two stale open terms (a data anomaly) closes every one but the observed seat', () => {
    const seats: readonly ObservedSeat[] = [
      { legislatorId: 'L5', districtId: 'D-current', chamber: 'house', party: 'Republican' },
    ];
    const openTerms: readonly StoredOpenTerm[] = [
      {
        id: 'T-current',
        legislatorId: 'L5',
        districtId: 'D-current',
        startOn: '2025-11-18',
        party: 'Republican',
      },
      {
        id: 'T-stale-1',
        legislatorId: 'L5',
        districtId: 'D-old-1',
        startOn: '2019-11-18',
        party: 'Republican',
      },
      {
        id: 'T-stale-2',
        legislatorId: 'L5',
        districtId: 'D-old-2',
        startOn: '2017-11-18',
        party: 'Republican',
      },
    ];
    const plan = planTermReconciliation(seats, openTerms, TURNOVER_WINDOW);

    expect(plan.closes.map((close) => close.termId).sort()).toEqual(['T-stale-1', 'T-stale-2']);
    expect(plan.opens).toEqual([]);
    expect(plan.unchanged).toBe(1);
  });

  it('legislators absent from the observed seats are left entirely alone (the deactivation sweep handles them)', () => {
    const openTerms: readonly StoredOpenTerm[] = [
      {
        id: 'T-untouched',
        legislatorId: 'L-absent',
        districtId: 'D-1',
        startOn: '2025-11-18',
        party: 'Democratic',
      },
    ];
    const plan = planTermReconciliation([], openTerms, TURNOVER_WINDOW);

    expect(plan.closes).toEqual([]);
    expect(plan.opens).toEqual([]);
    expect(plan.unchanged).toBe(0);
  });
});
