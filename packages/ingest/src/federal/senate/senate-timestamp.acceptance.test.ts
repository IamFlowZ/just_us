/**
 * Independent acceptance tests for card M1-05's third acceptance criterion (the timestamp half):
 * "Detail parsing handles vote_date like 'September 24, 2026,  01:45 PM' (Eastern)", plus the
 * attack-list's DST edges (spring-forward gap, fall-back overlap). Derived from
 * docs/design/M1-05-senate-votes.md §3.3's reference-value table, independent of
 * senate-timestamp.test.ts and eastern-time.test.ts.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parseSenateTimestamp } from './senate-timestamp.js';
import { easternWallTimeToInstant } from './support/eastern-time.js';

describe('parseSenateTimestamp: the acceptance-criterion example and its variants', () => {
  it("'September 24, 2026,  01:45 PM' (two spaces after the year comma) parses to Eastern 17:45Z", () => {
    const result = parseSenateTimestamp('September 24, 2026,  01:45 PM');
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.calendarDate).toBe('2026-09-24');
    expect(result.value.instant.toISOString()).toBe('2026-09-24T17:45:00.000Z');
  });

  it('a single space after the year comma is accepted the same way', () => {
    const oneSpace = parseSenateTimestamp('September 24, 2026, 01:45 PM');
    const twoSpaces = parseSenateTimestamp('September 24, 2026,  01:45 PM');
    expect(oneSpace).toEqual(twoSpaces);
  });

  it('12:05 AM is 00:05 and 12:30 PM is 12:30 (the 12-hour-clock edge)', () => {
    const midnight = parseSenateTimestamp('January 15, 2026, 12:05 AM');
    const noon = parseSenateTimestamp('January 15, 2026, 12:30 PM');
    expect(midnight.ok && midnight.value.instant.toISOString()).toBe('2026-01-15T05:05:00.000Z');
    expect(noon.ok && noon.value.instant.toISOString()).toBe('2026-01-15T17:30:00.000Z');
  });

  it('calendarDate is the printed date, never re-derived from the UTC instant', () => {
    // 11:30 PM Eastern on the 24th is already the 25th in UTC; calendarDate must still read '24'.
    const result = parseSenateTimestamp('September 24, 2026, 11:30 PM');
    expect(result.ok && result.value.calendarDate).toBe('2026-09-24');
    expect(result.ok && result.value.instant.toISOString().startsWith('2026-09-25')).toBe(true);
  });
});

describe('parseSenateTimestamp: adversarial input', () => {
  it.each([
    ['February 30, 2026, 01:00 PM', 'invalid-calendar-date'],
    ['September 24, 2026, 13:00 PM', 'invalid-clock-time'],
    ['Sept 24, 2026, 01:45 PM', 'unknown-month'],
    ['not a timestamp at all', 'unrecognized-format'],
    ['September 24, 2026, 00:45 PM', 'invalid-clock-time'], // hour12 must be 1-12, not 0
  ] as const)('%s -> %s', (input, reason) => {
    const result = parseSenateTimestamp(input);
    expect(result.ok).toBe(false);
    expect(!result.ok && result.error.reason).toBe(reason);
  });
});

describe('easternWallTimeToInstant: DST edges (design §3.3 reference table)', () => {
  it.each([
    ['2026-09-24', '13:45', '2026-09-24T17:45:00.000Z'], // EDT
    ['2026-01-15', '15:00', '2026-01-15T20:00:00.000Z'], // EST
    ['2026-03-08', '01:59', '2026-03-08T06:59:00.000Z'], // last minute before the spring-forward gap
    // The spring-forward gap (02:00-02:59 on the second Sunday of March) does not exist: the
    // design's rule shifts it forward by the gap using the offset in force BEFORE the gap (EST),
    // landing on 03:30 EDT = 07:30Z, not the naive 06:30Z a guess-and-recheck might produce.
    ['2026-03-08', '02:30', '2026-03-08T07:30:00.000Z'],
    ['2026-03-08', '03:00', '2026-03-08T07:00:00.000Z'], // EDT, just after the gap
    ['2026-11-01', '00:59', '2026-11-01T04:59:00.000Z'], // EDT, just before the fall-back hour
    // The fall-back hour (01:00-01:59 on the first Sunday of November) is ambiguous: the design
    // picks the EARLIER instant (still EDT), not the later EST occurrence.
    ['2026-11-01', '01:30', '2026-11-01T05:30:00.000Z'],
    ['2026-11-01', '02:00', '2026-11-01T07:00:00.000Z'], // EST, unambiguous again
    ['2021-01-01', '13:38', '2021-01-01T18:38:00.000Z'], // vote 116-2-00292's own timestamp
  ])('%s %s Eastern -> %s', (date, time, expectedIso) => {
    expect(easternWallTimeToInstant(date, time).toISOString()).toBe(expectedIso);
  });

  it('is independent of the host time zone (spring-forward gap, checked under three TZ settings)', () => {
    const originalTz = process.env['TZ'];
    try {
      const results = ['UTC', 'Asia/Kolkata', 'America/Indianapolis'].map((tz) => {
        process.env['TZ'] = tz;
        return easternWallTimeToInstant('2026-03-08', '02:30').toISOString();
      });
      expect(new Set(results).size).toBe(1);
      expect(results[0]).toBe('2026-03-08T07:30:00.000Z');
    } finally {
      process.env['TZ'] = originalTz;
    }
  });

  it('is independent of the host time zone (fall-back overlap, checked under three TZ settings)', () => {
    const originalTz = process.env['TZ'];
    try {
      const results = ['UTC', 'Asia/Kolkata', 'America/Indianapolis'].map((tz) => {
        process.env['TZ'] = tz;
        return easternWallTimeToInstant('2026-11-01', '01:30').toISOString();
      });
      expect(new Set(results).size).toBe(1);
      expect(results[0]).toBe('2026-11-01T05:30:00.000Z');
    } finally {
      process.env['TZ'] = originalTz;
    }
  });
});

describe('parseSenateTimestamp: host time zone independence end to end', () => {
  let originalTz: string | undefined;
  beforeEach(() => {
    originalTz = process.env['TZ'];
    process.env['TZ'] = 'Asia/Kolkata';
  });
  afterEach(() => {
    process.env['TZ'] = originalTz;
  });

  it('parses the acceptance-criterion example the same way under a non-US host time zone', () => {
    const result = parseSenateTimestamp('September 24, 2026,  01:45 PM');
    expect(result.ok && result.value.instant.toISOString()).toBe('2026-09-24T17:45:00.000Z');
  });
});
