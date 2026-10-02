import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  addCalendarDays,
  easternCalendarDate,
  easternOffsetMinutesAt,
  easternStartOfDay,
  easternWallTimeToInstant,
  isCalendarDate,
  isWallTime,
  parseClerkActionDate,
  utcMidnight,
} from './eastern-time.js';

describe('easternWallTimeToInstant', () => {
  // M1-05 §3.3 reference values: Temporal 'compatible' disambiguation.
  it.each([
    ['2026-09-24', '13:45', '2026-09-24T17:45:00.000Z', 'EDT'],
    ['2026-01-15', '15:00', '2026-01-15T20:00:00.000Z', 'EST'],
    ['2026-03-08', '01:59', '2026-03-08T06:59:00.000Z', 'EST, last minute before the gap'],
    [
      '2026-03-08',
      '02:30',
      '2026-03-08T07:30:00.000Z',
      'nonexistent: shifted forward to 03:30 EDT',
    ],
    ['2026-03-08', '03:00', '2026-03-08T07:00:00.000Z', 'EDT'],
    ['2026-11-01', '00:59', '2026-11-01T04:59:00.000Z', 'EDT'],
    ['2026-11-01', '01:30', '2026-11-01T05:30:00.000Z', 'ambiguous: the earlier (EDT)'],
    ['2026-11-01', '02:00', '2026-11-01T07:00:00.000Z', 'EST'],
    ['2021-01-01', '13:38', '2021-01-01T18:38:00.000Z', 'EST'],
    ['2025-07-03', '14:31:40', '2025-07-03T18:31:40.000Z', 'seconds (Congress.gov actionTime)'],
  ])('%s %s → %s (%s)', (date, time, expected) => {
    expect(easternWallTimeToInstant(date, time).toISOString()).toBe(expected);
  });

  it('rejects invalid wall times', () => {
    expect(() => easternWallTimeToInstant('2026-02-30', '10:00')).toThrow(RangeError);
    expect(() => easternWallTimeToInstant('2026-02-01', '24:00')).toThrow(RangeError);
    expect(() => easternWallTimeToInstant('2026-02-01', '9:00')).toThrow(RangeError);
  });

  it('reads the offset in both seasons', () => {
    expect(easternOffsetMinutesAt(Date.parse('2026-07-01T12:00:00Z'))).toBe(-240);
    expect(easternOffsetMinutesAt(Date.parse('2026-01-01T12:00:00Z'))).toBe(-300);
  });
});

describe('easternCalendarDate', () => {
  it('uses the New York date, not UTC', () => {
    expect(easternCalendarDate(new Date('2026-03-26T03:30:00Z'))).toBe('2026-03-25');
    expect(easternCalendarDate(new Date('2025-07-05T03:59:59Z'))).toBe('2025-07-04');
    expect(easternCalendarDate(new Date('2025-07-01T04:00:00Z'))).toBe('2025-07-01');
  });
});

describe('date helpers', () => {
  it('parses Clerk action dates', () => {
    expect(parseClerkActionDate('15-Sep-2026')).toBe('2026-09-15');
    expect(parseClerkActionDate('3-Jan-2025')).toBe('2025-01-03');
    expect(parseClerkActionDate('31-Apr-2026')).toBeUndefined();
    expect(parseClerkActionDate('15-Sept-2026')).toBeUndefined();
    expect(parseClerkActionDate('2026-09-15')).toBeUndefined();
  });

  it('validates dates and times', () => {
    expect(isCalendarDate('2024-02-29')).toBe(true);
    expect(isCalendarDate('2025-02-29')).toBe(false);
    expect(isWallTime('23:59:59')).toBe(true);
    expect(isWallTime('12:60')).toBe(false);
  });

  it('computes UTC midnights and day offsets', () => {
    expect(utcMidnight('2026-09-26').toISOString()).toBe('2026-09-26T00:00:00.000Z');
    expect(() => utcMidnight('2026-13-01')).toThrow(RangeError);
    expect(addCalendarDays('2026-09-26', -60)).toBe('2026-07-28');
  });
});

// Cases merged from M1-05's copy of this module (deleted by M1-08): the guards, the exact DST switch,
// easternStartOfDay, and host time-zone independence.
describe('Eastern time: guards and DST edges', () => {
  it('rejects a non-finite instant and an invalid Date', () => {
    expect(() => easternOffsetMinutesAt(Number.NaN)).toThrow(RangeError);
    expect(() => easternOffsetMinutesAt(Number.POSITIVE_INFINITY)).toThrow(RangeError);
    expect(() => easternCalendarDate(new Date(Number.NaN))).toThrow(RangeError);
  });

  it('switches exactly at 07:00Z on the second Sunday of March 2026', () => {
    expect(easternOffsetMinutesAt(Date.parse('2026-03-08T06:59:59Z'))).toBe(-300);
    expect(easternOffsetMinutesAt(Date.parse('2026-03-08T07:00:00Z'))).toBe(-240);
  });

  it('maps the spring-forward gap forward (07:30Z), not back to 01:30 EST (06:30Z)', () => {
    expect(easternWallTimeToInstant('2026-03-08', '02:30').toISOString()).not.toBe(
      '2026-03-08T06:30:00.000Z',
    );
  });

  it('rejects more malformed input', () => {
    expect(() => easternWallTimeToInstant('2026-9-24', '12:00')).toThrow(RangeError);
    expect(() => easternWallTimeToInstant('2026-09-24', '12:60')).toThrow(RangeError);
    expect(() => easternWallTimeToInstant('2026-09-24', '1:45')).toThrow(RangeError);
  });

  it('uses the New York date around midnight UTC', () => {
    expect(easternCalendarDate(new Date('2026-09-25T03:30:00Z'))).toBe('2026-09-24');
    expect(easternCalendarDate(new Date('2026-09-25T04:00:00Z'))).toBe('2026-09-25');
    expect(easternCalendarDate(new Date('2027-01-03T04:59:00Z'))).toBe('2027-01-02');
  });
});

describe('easternStartOfDay', () => {
  it('is Eastern midnight, in both seasons', () => {
    expect(easternStartOfDay('2026-09-24').toISOString()).toBe('2026-09-24T04:00:00.000Z');
    expect(easternStartOfDay('2026-01-14').toISOString()).toBe('2026-01-14T05:00:00.000Z');
    expect(() => easternStartOfDay('2026-02-30')).toThrow(RangeError);
  });
});

describe('host time zone independence', () => {
  const TIME_ZONE_VARIABLE = 'TZ';
  const originalTimeZone = process.env[TIME_ZONE_VARIABLE];
  const vectors = [
    ['2026-09-24', '13:45'],
    ['2026-03-08', '02:30'],
    ['2026-11-01', '01:30'],
    ['2021-01-01', '13:38'],
  ] as const;
  const computeAll = (): readonly string[] =>
    vectors.map(([date, time]) => easternWallTimeToInstant(date, time).toISOString());
  let hostValues: readonly string[] = [];

  beforeAll(() => {
    hostValues = computeAll();
    process.env[TIME_ZONE_VARIABLE] = 'Asia/Kolkata';
  });

  afterAll(() => {
    if (originalTimeZone === undefined) {
      delete process.env[TIME_ZONE_VARIABLE];
    } else {
      process.env[TIME_ZONE_VARIABLE] = originalTimeZone;
    }
  });

  it('gives identical instants under TZ=Asia/Kolkata', () => {
    expect(new Date(Date.UTC(2026, 0, 1)).getTimezoneOffset()).toBe(-330);
    expect(computeAll()).toEqual(hostValues);
  });
});
