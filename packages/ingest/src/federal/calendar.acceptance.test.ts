/**
 * Independent acceptance tests for the attack-list item "weekly-pass eligibility around January 3
 * (congress/session rollover)". `shouldRunFullPass` (senate-votes-session.ts) gates the automatic
 * weekly full pass on `isLatestSession`, which in turn is built on `sessionsToIngest` /
 * `congressForDate`. Derived from CLAUDE.md's calendar facts (120th Congress convenes January 3,
 * 2027) and docs/design/M1-05-senate-votes.md §4.2, independent of calendar.test.ts.
 */
import { describe, expect, it } from 'vitest';
import { congressForDate, isLatestSession, sessionsToIngest, sessionYear } from './calendar.js';

describe('sessionYear: the missing-year derivation the menu parser relies on', () => {
  it.each([
    [119, 2, 2026],
    [119, 1, 2025],
    [116, 2, 2020],
    [101, 1, 1989],
  ] as const)('(%s, %s) -> %s', (congress, session, expected) => {
    expect(sessionYear(congress, session)).toBe(expected);
  });
});

describe('congress/session rollover around January 3 (the 119th -> 120th boundary)', () => {
  it('on January 2, 2027 (Eastern), the 119th is still current and both its sessions have begun', () => {
    // 2027-01-02T17:00:00Z is noon Eastern (EST, UTC-5): still the calendar date 2027-01-02.
    const justBefore = new Date('2027-01-02T17:00:00Z');
    expect(congressForDate(justBefore)).toBe(119);
    expect(sessionsToIngest(119, justBefore)).toEqual([1, 2]);
    expect(sessionsToIngest(120, justBefore)).toEqual([]); // the 120th has not convened yet
  });

  it('on January 3, 2027 (Eastern), the 120th Congress has convened and its session 1 has begun', () => {
    const convening = new Date('2027-01-03T17:00:00Z'); // noon Eastern, EST
    expect(congressForDate(convening)).toBe(120);
    expect(sessionsToIngest(120, convening)).toEqual([1]);
    expect(sessionsToIngest(119, convening)).toEqual([1, 2]); // now a past Congress: both sessions
  });

  it('isLatestSession(119, 2, ·) is true both just before and just after the 120th convenes', () => {
    // "Latest" means the most recent SESSION of that Congress, not "the Congress currently in
    // session" -- 119-2 remains its own Congress's latest session forever once it has begun.
    const justBefore = new Date('2027-01-02T17:00:00Z');
    const after = new Date('2027-06-01T00:00:00Z');
    expect(isLatestSession(119, 2, justBefore)).toBe(true);
    expect(isLatestSession(119, 2, after)).toBe(true);
    expect(isLatestSession(119, 1, justBefore)).toBe(false);
  });

  it('isLatestSession(120, 1, ·) is already true the instant the 120th convenes', () => {
    const convening = new Date('2027-01-03T17:00:00Z');
    expect(isLatestSession(120, 1, convening)).toBe(true);
  });

  it('isLatestSession(120, 2, ·) only becomes true once session 2 of the 120th has begun', () => {
    // sessionYear(120, 2) = 2028, so session 2 begins 2028-01-03.
    const beforeSession2 = new Date('2027-06-01T00:00:00Z');
    const afterSession2 = new Date('2028-02-01T00:00:00Z');
    expect(isLatestSession(120, 2, beforeSession2)).toBe(false); // session 2 does not exist yet
    expect(isLatestSession(120, 1, beforeSession2)).toBe(true);
    expect(sessionsToIngest(120, afterSession2)).toEqual([1, 2]);
    expect(isLatestSession(120, 2, afterSession2)).toBe(true);
    expect(isLatestSession(120, 1, afterSession2)).toBe(false);
  });

  it('a Congress that has not convened yet has no sessions to ingest at all', () => {
    expect(sessionsToIngest(200, new Date('2026-09-27T00:00:00Z'))).toEqual([]);
  });
});
