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

/** The M1-02 seed's researched start of the 2026 session (F7). */
const SEEDED_2026_START = '2025-11-18';

function window(
  previousObservedOn: string | null,
  observedOn: string,
  latestStartedSessionStartOn: string | null = SEEDED_2026_START,
): ObservationWindow {
  return { previousObservedOn, observedOn, latestStartedSessionStartOn };
}

describe('Indiana general elections', () => {
  it('are the first Tuesday after the first Monday of November in even years', () => {
    expect(indianaGeneralElectionDates(2022, 2028)).toEqual([
      '2022-11-08',
      '2024-11-05',
      '2026-11-03',
      '2028-11-07',
    ]);
  });

  it('skip odd years', () => {
    expect(indianaGeneralElectionDates(2025, 2025)).toEqual([]);
  });

  it('the latest one strictly before a date', () => {
    expect(latestGeneralElectionBefore('2026-09-27')).toBe('2024-11-05');
    expect(latestGeneralElectionBefore('2026-11-03')).toBe('2024-11-05');
    expect(latestGeneralElectionBefore('2026-11-04')).toBe('2026-11-03');
    expect(latestGeneralElectionBefore('2027-03-10')).toBe('2026-11-03');
  });
});

describe('isElectionAttributable', () => {
  it('holds when the observation window straddles the election', () => {
    expect(isElectionAttributable(window('2026-10-30', '2026-11-12'))).toEqual({
      attributable: true,
      electionOn: '2026-11-03',
    });
  });

  it(`holds within ${TURNOVER_GRACE_DAYS} days after the day after the election, even when P is after it`, () => {
    expect(isElectionAttributable(window('2026-11-12', '2026-11-25')).attributable).toBe(true);
    expect(isElectionAttributable(window('2026-12-01', '2027-01-03')).attributable).toBe(true);
    expect(isElectionAttributable(window('2026-12-01', '2027-01-04')).attributable).toBe(false);
  });

  it('does not hold for a mid-term change seen months later', () => {
    expect(isElectionAttributable(window('2027-03-01', '2027-03-10')).attributable).toBe(false);
    expect(isElectionAttributable(window('2026-09-27', '2026-10-15')).attributable).toBe(false);
  });
});

describe('deriveTermStart', () => {
  it('first sync (P null): max(S′, G + 1), a lower bound (design §4.2 worked example)', () => {
    expect(deriveTermStart(window(null, '2026-09-27'))).toEqual({
      date: '2025-11-18',
      basis: 'initial-lower-bound',
    });
  });

  it('first sync without a started session: the day after the latest election', () => {
    expect(deriveTermStart(window(null, '2026-09-27', null))).toEqual({
      date: '2024-11-06',
      basis: 'initial-lower-bound',
    });
  });

  it('first sync is capped at the run date (synthetic: S′ later than R)', () => {
    expect(deriveTermStart(window(null, '2026-09-27', '2026-10-01'))).toEqual({
      date: '2026-09-27',
      basis: 'initial-lower-bound',
    });
  });

  it('an election-attributable newcomer starts the day after the election', () => {
    expect(deriveTermStart(window('2026-10-30', '2026-11-12'))).toEqual({
      date: '2026-11-04',
      basis: 'general-election',
    });
    // Upstream curated late: still attributed to the election within the grace period.
    expect(deriveTermStart(window('2026-11-12', '2026-11-25'))).toEqual({
      date: '2026-11-04',
      basis: 'general-election',
    });
  });

  it('a mid-term appointment starts on the run date', () => {
    expect(deriveTermStart(window('2027-03-01', '2027-03-10'))).toEqual({
      date: '2027-03-10',
      basis: 'run-date',
    });
  });
});

describe('deriveTermEnd', () => {
  it('a seat vacated at the election ends on election day, meeting the successor’s G + 1 start', () => {
    const turnover = window('2026-10-30', '2026-11-12');
    expect(deriveTermEnd(turnover, SEEDED_2026_START)).toEqual({
      date: '2026-11-03',
      basis: 'general-election',
    });
    expect(deriveTermStart(turnover).date).toBe('2026-11-04');
  });

  it('within the grace period the end is still election day', () => {
    expect(deriveTermEnd(window('2026-11-12', '2026-11-25'), SEEDED_2026_START)).toEqual({
      date: '2026-11-03',
      basis: 'general-election',
    });
  });

  it('a resignation first seen mid-term ends the day before the run date', () => {
    expect(deriveTermEnd(window('2027-03-01', '2027-03-10'), '2026-11-04')).toEqual({
      date: '2027-03-09',
      basis: 'run-date',
    });
  });

  it('never ends before the term started (a seat opened and closed within one day)', () => {
    expect(deriveTermEnd(window('2027-03-10', '2027-03-10'), '2027-03-10')).toEqual({
      date: '2027-03-10',
      basis: 'run-date',
    });
  });

  it('a term that began after the election is not closed at the election', () => {
    expect(deriveTermEnd(window('2026-10-30', '2026-11-12'), '2026-11-04')).toEqual({
      date: '2026-11-11',
      basis: 'run-date',
    });
  });
});
