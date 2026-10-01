import { describe, expect, it } from 'vitest';
import type { ObservationWindow } from './term-dates.js';
import { planTermReconciliation } from './term-reconciliation.js';

// Synthetic ids: the planner only compares them.
const SEAT_46 = {
  legislatorId: 'hunley',
  districtId: 'district-sd-46',
  chamber: 'senate',
  party: 'Democratic',
} as const;
const FIRST_SYNC: ObservationWindow = {
  previousObservedOn: null,
  observedOn: '2026-09-27',
  latestStartedSessionStartOn: '2025-11-18',
};
const AFTER_ELECTION: ObservationWindow = {
  previousObservedOn: '2026-10-30',
  observedOn: '2026-11-12',
  latestStartedSessionStartOn: '2025-11-18',
};
const MID_TERM: ObservationWindow = {
  previousObservedOn: '2027-03-01',
  observedOn: '2027-03-10',
  latestStartedSessionStartOn: '2025-11-18',
};

describe('planTermReconciliation', () => {
  it('opens a seat with no open term (first sync: initial lower bound)', () => {
    const plan = planTermReconciliation([SEAT_46], [], FIRST_SYNC);
    expect(plan).toEqual({
      closes: [],
      partyUpdates: [],
      opens: [{ ...SEAT_46, start: { date: '2025-11-18', basis: 'initial-lower-bound' } }],
      unchanged: 0,
    });
  });

  it('leaves a matching open term alone', () => {
    const plan = planTermReconciliation(
      [SEAT_46],
      [
        {
          id: 't1',
          legislatorId: 'hunley',
          districtId: 'district-sd-46',
          startOn: '2025-11-18',
          party: 'Democratic',
        },
      ],
      MID_TERM,
    );
    expect(plan).toEqual({ closes: [], partyUpdates: [], opens: [], unchanged: 1 });
  });

  it('updates the party of the open term in place', () => {
    const plan = planTermReconciliation(
      [{ ...SEAT_46, party: 'Independent' }],
      [
        {
          id: 't1',
          legislatorId: 'hunley',
          districtId: 'district-sd-46',
          startOn: '2025-11-18',
          party: 'Democratic',
        },
      ],
      MID_TERM,
    );
    expect(plan.partyUpdates).toEqual([{ termId: 't1', party: 'Independent' }]);
    expect(plan.opens).toEqual([]);
  });

  it('closes the old seat at the election and opens the new one the day after (turnover window)', () => {
    const plan = planTermReconciliation(
      [{ ...SEAT_46, districtId: 'district-sd-45' }],
      [
        {
          id: 't1',
          legislatorId: 'hunley',
          districtId: 'district-sd-46',
          startOn: '2025-11-18',
          party: 'Democratic',
        },
      ],
      AFTER_ELECTION,
    );
    expect(plan.closes).toEqual([
      { termId: 't1', end: { date: '2026-11-03', basis: 'general-election' } },
    ]);
    expect(plan.opens.map((open) => [open.districtId, open.start])).toEqual([
      ['district-sd-45', { date: '2026-11-04', basis: 'general-election' }],
    ]);
  });

  it('closes a mid-term change the day before the run and opens it on the run date', () => {
    const plan = planTermReconciliation(
      [{ ...SEAT_46, districtId: 'district-sd-45' }],
      [
        {
          id: 't1',
          legislatorId: 'hunley',
          districtId: 'district-sd-46',
          startOn: '2025-11-18',
          party: 'Democratic',
        },
      ],
      MID_TERM,
    );
    expect(plan.closes).toEqual([{ termId: 't1', end: { date: '2027-03-09', basis: 'run-date' } }]);
    expect(plan.opens[0]?.start).toEqual({ date: '2027-03-10', basis: 'run-date' });
  });

  it('closes extra open terms but keeps the one in the observed district, and ignores other legislators', () => {
    const plan = planTermReconciliation(
      [SEAT_46],
      [
        {
          id: 't1',
          legislatorId: 'hunley',
          districtId: 'district-sd-46',
          startOn: '2025-11-18',
          party: 'Democratic',
        },
        {
          id: 't2',
          legislatorId: 'hunley',
          districtId: 'district-hd-07',
          startOn: '2025-11-18',
          party: 'Democratic',
        },
        {
          id: 't3',
          legislatorId: 'someone-else',
          districtId: 'district-hd-07',
          startOn: '2025-11-18',
          party: 'Republican',
        },
      ],
      MID_TERM,
    );
    expect(plan.closes.map((close) => close.termId)).toEqual(['t2']);
    expect(plan.unchanged).toBe(1);
  });
});
