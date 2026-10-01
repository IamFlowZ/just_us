/**
 * Acceptance tests for the term-date derivation behind AC2 and the implementer's attack-list item
 * "roster turnover and term dates around Nov 3, 2026" (docs/design/M1-06-open-states.md §3.6, §4.2:
 * Indiana Constitution art. 4 §3 — terms run "from the day next after their general election"; the
 * card's worked turnover example: P 2026-10-30 / R 2026-11-12 -> end 2026-11-03, start 2026-11-04;
 * P 2026-11-12 / R 2026-11-25 -> still attributed to G (60-day grace); R 2027-03-10 -> end
 * 2027-03-09, start 2027-03-10 (run-date); end never earlier than start).
 */
import { describe, expect, it } from 'vitest';
import {
  deriveTermEnd,
  deriveTermStart,
  indianaGeneralElectionDates,
  isElectionAttributable,
  latestGeneralElectionBefore,
  type ObservationWindow,
  TURNOVER_GRACE_DAYS,
} from './term-dates.js';

function windowOf(input: {
  readonly previousObservedOn: string | null;
  readonly observedOn: string;
  readonly latestStartedSessionStartOn?: string | null;
}): ObservationWindow {
  return {
    previousObservedOn: input.previousObservedOn,
    observedOn: input.observedOn,
    latestStartedSessionStartOn: input.latestStartedSessionStartOn ?? null,
  };
}

describe('Indiana general election calendar', () => {
  it('is the first Tuesday after the first Monday of November, even years only', () => {
    expect(indianaGeneralElectionDates(2022, 2028)).toEqual([
      '2022-11-08',
      '2024-11-05',
      '2026-11-03',
      '2028-11-07',
    ]);
  });

  it('excludes odd years entirely', () => {
    expect(indianaGeneralElectionDates(2025, 2025)).toEqual([]);
  });

  it('finds the latest election strictly before a given date', () => {
    expect(latestGeneralElectionBefore('2026-09-27')).toBe('2024-11-05');
    expect(latestGeneralElectionBefore('2026-11-04')).toBe('2026-11-03');
    expect(latestGeneralElectionBefore('2027-03-10')).toBe('2026-11-03');
  });
});

describe('deriveTermStart / deriveTermEnd (attack list: roster turnover around Nov 3, 2026)', () => {
  it('first sync (P null): start is max(latest started session, day after the last election), capped at R', () => {
    const window = windowOf({
      previousObservedOn: null,
      observedOn: '2026-09-27',
      latestStartedSessionStartOn: '2025-11-18',
    });
    expect(deriveTermStart(window)).toEqual({ date: '2025-11-18', basis: 'initial-lower-bound' });
  });

  it('first sync with no started session yet falls back to the day after the election, capped at R', () => {
    const window = windowOf({
      previousObservedOn: null,
      observedOn: '2026-09-27',
      latestStartedSessionStartOn: null,
    });
    expect(deriveTermStart(window)).toEqual({ date: '2024-11-06', basis: 'initial-lower-bound' });
  });

  it('the worked election-turnover example: P 2026-10-30 / R 2026-11-12 attributes the change to G', () => {
    const window = windowOf({ previousObservedOn: '2026-10-30', observedOn: '2026-11-12' });
    expect(isElectionAttributable(window)).toEqual({
      attributable: true,
      electionOn: '2026-11-03',
    });
    expect(deriveTermStart(window)).toEqual({ date: '2026-11-04', basis: 'general-election' });
    // A departing member's open term (e.g. opened 2025-11-18, well before the election) closes on G.
    expect(deriveTermEnd(window, '2025-11-18')).toEqual({
      date: '2026-11-03',
      basis: 'general-election',
    });
  });

  it('the pairing never overlaps and never leaves a gap: a departure end (G) and an arrival start (G+1)', () => {
    const window = windowOf({ previousObservedOn: '2026-10-30', observedOn: '2026-11-12' });
    const end = deriveTermEnd(window, '2025-11-18');
    const start = deriveTermStart(window);
    expect(end.date).toBe('2026-11-03');
    expect(start.date).toBe('2026-11-04');
  });

  it('the 60-day grace period: upstream noticed late (P 2026-11-12 / R 2026-11-25) still attributes to G', () => {
    const window = windowOf({ previousObservedOn: '2026-11-12', observedOn: '2026-11-25' });
    expect(isElectionAttributable(window).attributable).toBe(true);
    expect(deriveTermStart(window)).toEqual({ date: '2026-11-04', basis: 'general-election' });
  });

  it('exactly at the edge of the grace window (G + 1 + 60 days) is still attributable', () => {
    // G = 2026-11-03; G + 1 = 2026-11-04; + 60 days = 2027-01-03.
    const window = windowOf({ previousObservedOn: '2026-12-01', observedOn: '2027-01-03' });
    expect(TURNOVER_GRACE_DAYS).toBe(60);
    expect(isElectionAttributable(window).attributable).toBe(true);
  });

  it('one day past the grace window is a run-date change, not an election one', () => {
    const window = windowOf({ previousObservedOn: '2026-12-01', observedOn: '2027-01-04' });
    expect(isElectionAttributable(window).attributable).toBe(false);
  });

  it('the worked post-grace example: R 2027-03-10 is a plain run-date change (a resignation)', () => {
    const window = windowOf({ previousObservedOn: '2026-11-12', observedOn: '2027-03-10' });
    expect(isElectionAttributable(window).attributable).toBe(false);
    expect(deriveTermStart(window)).toEqual({ date: '2027-03-10', basis: 'run-date' });
    expect(deriveTermEnd(window, '2025-11-18')).toEqual({ date: '2027-03-09', basis: 'run-date' });
  });

  it("end is never earlier than the term's own start_on, even on a same-day open-and-close", () => {
    const window = windowOf({ previousObservedOn: '2027-03-09', observedOn: '2027-03-10' });
    const end = deriveTermEnd(window, '2027-03-10');
    expect(end.date >= '2027-03-10').toBe(true);
  });

  it('a term that started exactly on the election day still closes on the election day, not before', () => {
    const window = windowOf({ previousObservedOn: '2026-10-30', observedOn: '2026-11-12' });
    const end = deriveTermEnd(window, '2026-11-03');
    expect(end).toEqual({ date: '2026-11-03', basis: 'general-election' });
  });

  it('an election-attributable window does not close a term that started AFTER the election (it is not the departing seat)', () => {
    const window = windowOf({ previousObservedOn: '2026-10-30', observedOn: '2026-11-12' });
    const end = deriveTermEnd(window, '2026-11-05');
    // termStartOn (2026-11-05) > electionOn (2026-11-03): falls through to the run-date rule.
    expect(end.basis).toBe('run-date');
    expect(end.date >= '2026-11-05').toBe(true);
  });
});
