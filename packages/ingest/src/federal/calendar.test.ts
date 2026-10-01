import { describe, expect, it } from 'vitest';
import {
  congressEndDate,
  congressForDate,
  congressFromTermSourceRef,
  congressLastDay,
  congressSessionName,
  congressStartDate,
  congressTermSourceRef,
  dayBefore,
  districtCycleForCongress,
  EARLIEST_HOUSE_VOTE_CONGRESS,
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
