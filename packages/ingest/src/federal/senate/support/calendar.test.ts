import { describe, expect, it } from 'vitest';
import {
  congressEndDate,
  congressForDate,
  congressOrdinal,
  congressSessionName,
  congressStartDate,
  congressStartYear,
  isCongressSession,
  isLatestSession,
  sessionsToIngest,
  sessionYear,
} from './calendar.js';

describe('sessionYear', () => {
  it.each([
    [119, 2, 2026],
    [119, 1, 2025],
    [116, 2, 2020],
    [101, 1, 1989],
    [120, 1, 2027],
  ] as const)('(%i, %i) → %i', (congress, session, year) => {
    expect(sessionYear(congress, session)).toBe(year);
  });

  it('rejects a non-Congress number', () => {
    expect(() => congressStartYear(0)).toThrow(RangeError);
    expect(() => congressStartYear(1.5)).toThrow(RangeError);
  });
});

describe('congress session row values', () => {
  it('match the M1-02 seed for the 119th', () => {
    expect(congressStartDate(119)).toBe('2025-01-03');
    expect(congressEndDate(119)).toBe('2027-01-03');
    expect(congressSessionName(119)).toBe('119th Congress');
  });

  it.each([
    [101, '101st Congress'],
    [102, '102nd Congress'],
    [103, '103rd Congress'],
    [111, '111th Congress'],
    [112, '112th Congress'],
    [113, '113th Congress'],
    [120, '120th Congress'],
    [121, '121st Congress'],
    [122, '122nd Congress'],
  ] as const)('%i → %s', (congress, name) => {
    expect(congressSessionName(congress)).toBe(name);
  });
});

describe('congressOrdinal', () => {
  it('prints the ordinal congress.gov URLs and session names use', () => {
    expect(congressOrdinal(119)).toBe('119th');
    expect(congressOrdinal(121)).toBe('121st');
    expect(congressOrdinal(112)).toBe('112th');
    expect(() => congressOrdinal(0)).toThrow(RangeError);
  });
});

describe('congressForDate', () => {
  it('turns over on January 3 Eastern', () => {
    expect(congressForDate(new Date('2027-01-02T17:00:00Z'))).toBe(119);
    expect(congressForDate(new Date('2027-01-03T04:59:00Z'))).toBe(119);
    expect(congressForDate(new Date('2027-01-03T05:00:00Z'))).toBe(120);
    expect(congressForDate(new Date('2026-09-27T12:00:00Z'))).toBe(119);
  });
});

describe('sessionsToIngest', () => {
  it('lists both sessions of a past Congress', () => {
    expect(sessionsToIngest(118, new Date('2026-09-27T12:00:00Z'))).toEqual([1, 2]);
  });

  it('lists only session 1 of the current Congress before its second January 3', () => {
    expect(sessionsToIngest(119, new Date('2025-06-01T12:00:00Z'))).toEqual([1]);
    expect(sessionsToIngest(119, new Date('2026-01-03T04:59:00Z'))).toEqual([1]);
    expect(sessionsToIngest(119, new Date('2026-01-03T05:00:00Z'))).toEqual([1, 2]);
  });

  it('lists nothing for a future Congress', () => {
    expect(sessionsToIngest(120, new Date('2026-09-27T12:00:00Z'))).toEqual([]);
  });

  it('marks the newest begun session as latest', () => {
    const now = new Date('2026-09-27T12:00:00Z');
    expect(isLatestSession(119, 2, now)).toBe(true);
    expect(isLatestSession(119, 1, now)).toBe(false);
    expect(isLatestSession(119, 1, new Date('2025-06-01T12:00:00Z'))).toBe(true);
    expect(isLatestSession(120, 1, now)).toBe(false);
  });
});

describe('isCongressSession', () => {
  it('accepts 1 and 2 only', () => {
    expect([0, 1, 2, 3].map(isCongressSession)).toEqual([false, true, true, false]);
  });
});
