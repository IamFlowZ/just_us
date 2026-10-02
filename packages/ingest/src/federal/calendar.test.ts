import { describe, expect, it } from 'vitest';
import {
  congressEndDate,
  congressForDate,
  congressFromTermSourceRef,
  congressLastDay,
  congressSessionName,
  congressStartDate,
  congressStartYear,
  congressTermSourceRef,
  dayBefore,
  districtCycleForCongress,
  EARLIEST_HOUSE_VOTE_CONGRESS,
  isCongressSession,
  isLatestSession,
  sessionsToIngest,
  sessionYear,
  termEndDate,
  termStartDate,
} from './calendar.js';

describe('congress dates', () => {
  it('matches the M1-02 session seed for the 119th', () => {
    expect(congressStartDate(119)).toBe('2025-01-03');
    expect(congressEndDate(119)).toBe('2027-01-03');
    expect(congressLastDay(119)).toBe('2027-01-02');
    expect(congressSessionName(119)).toBe('119th Congress');
    expect(congressSessionName(121)).toBe('121st Congress');
  });

  it('knows which congress an instant falls in (Eastern calendar)', () => {
    // 2027-01-03T04:59Z is still 2027-01-02 in New York.
    expect(congressForDate(new Date('2027-01-03T04:59:00Z'))).toBe(119);
    expect(congressForDate(new Date('2027-01-03T05:00:00Z'))).toBe(120);
    expect(congressForDate(new Date('2026-09-26T12:00:00Z'))).toBe(119);
    expect(congressForDate(new Date('2025-01-02T12:00:00Z'))).toBe(118);
    expect(congressForDate(new Date('2025-01-03T12:00:00Z'))).toBe(119);
    expect(congressForDate(new Date('2024-06-01T12:00:00Z'))).toBe(118);
  });

  it('maps sessions to calendar years', () => {
    expect(sessionYear(119, 1)).toBe(2025);
    expect(sessionYear(119, 2)).toBe(2026);
    expect(sessionYear(116, 2)).toBe(2020);
    expect(sessionYear(101, 1)).toBe(1989);
  });

  it('lists the sessions to ingest', () => {
    expect(sessionsToIngest(118, new Date('2026-09-26T12:00:00Z'))).toEqual([1, 2]);
    expect(sessionsToIngest(119, new Date('2026-09-26T12:00:00Z'))).toEqual([1, 2]);
    expect(sessionsToIngest(119, new Date('2025-12-31T12:00:00Z'))).toEqual([1]);
    expect(sessionsToIngest(119, new Date('2026-01-03T12:00:00Z'))).toEqual([1, 2]);
    expect(sessionsToIngest(120, new Date('2026-09-26T12:00:00Z'))).toEqual([]);
  });

  it('knows the seeded district cycle', () => {
    expect(districtCycleForCongress(117)).toBeUndefined();
    expect(districtCycleForCongress(118)).toBe('2022');
    expect(districtCycleForCongress(122)).toBe('2022');
    expect(districtCycleForCongress(123)).toBeUndefined();
    expect(EARLIEST_HOUSE_VOTE_CONGRESS).toBe(117);
  });
});

describe('term dates (inclusive end_on convention)', () => {
  it('starts on Jan 3 and ends on Jan 2', () => {
    expect(termStartDate(2025)).toBe('2025-01-03');
    expect(termEndDate({ endYear: 2025, isCurrentMember: false })).toBe('2025-01-02');
    expect(termEndDate({ endYear: 2025, isCurrentMember: true })).toBeNull();
    expect(termEndDate({ endYear: null, isCurrentMember: false })).toBeNull();
    expect(termEndDate({ endYear: undefined, isCurrentMember: false })).toBeNull();
  });

  it('chains consecutive terms without a gap or overlap', () => {
    expect(dayBefore(termStartDate(2027))).toBe('2027-01-02');
    expect(dayBefore('2024-03-01')).toBe('2024-02-29');
    expect(dayBefore('2025-01-01')).toBe('2024-12-31');
  });

  it('round-trips term source refs', () => {
    expect(congressTermSourceRef(119)).toBe('congress:119');
    expect(congressFromTermSourceRef('congress:119')).toBe(119);
    expect(congressFromTermSourceRef('openstates:current_role')).toBeUndefined();
    expect(congressFromTermSourceRef(null)).toBeUndefined();
  });
});

// Cases merged from M1-05's copy of this module (deleted by M1-08).
describe('congress numbers, session names and the January rollover', () => {
  it('rejects a non-Congress number', () => {
    expect(() => congressStartYear(0)).toThrow(RangeError);
    expect(() => congressStartYear(1.5)).toThrow(RangeError);
    expect(sessionYear(120, 1)).toBe(2027);
  });

  it.each([
    [101, '101st Congress'],
    [102, '102nd Congress'],
    [103, '103rd Congress'],
    [111, '111th Congress'],
    [112, '112th Congress'],
    [113, '113th Congress'],
    [120, '120th Congress'],
    [122, '122nd Congress'],
  ] as const)('%i → %s', (congress, name) => {
    expect(congressSessionName(congress)).toBe(name);
  });

  it('turns over on January 3 Eastern', () => {
    expect(congressForDate(new Date('2027-01-02T17:00:00Z'))).toBe(119);
    expect(sessionsToIngest(119, new Date('2026-01-03T04:59:00Z'))).toEqual([1]);
    expect(sessionsToIngest(119, new Date('2026-01-03T05:00:00Z'))).toEqual([1, 2]);
  });

  it('marks the newest begun session as latest', () => {
    const now = new Date('2026-09-27T12:00:00Z');
    expect(isLatestSession(119, 2, now)).toBe(true);
    expect(isLatestSession(119, 1, now)).toBe(false);
    expect(isLatestSession(119, 1, new Date('2025-06-01T12:00:00Z'))).toBe(true);
    expect(isLatestSession(120, 1, now)).toBe(false);
  });

  it('accepts sessions 1 and 2 only', () => {
    expect([0, 1, 2, 3].map(isCongressSession)).toEqual([false, true, true, false]);
  });
});
