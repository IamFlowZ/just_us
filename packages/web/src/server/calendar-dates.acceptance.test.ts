/** Attack (8): calendar-dates edges. IsoDate is a day at UTC midnight whatever the host zone; instants are shown in Indiana time. */
import { afterEach, describe, expect, it } from 'vitest';
import { formatCalendarDate, formatDisplayTime } from './calendar-dates.js';

describe('formatCalendarDate / formatDisplayTime', () => {
  const originalZone = process.env['TZ'];
  afterEach(() => {
    if (originalZone === undefined) {
      delete process.env['TZ'];
    } else {
      process.env['TZ'] = originalZone;
    }
  });

  it.each([
    'Pacific/Kiritimati',
    'Pacific/Pago_Pago',
    'America/Los_Angeles',
    'UTC',
    'Asia/Kolkata',
  ])('shows a calendar date as that day under TZ=%s', (zone) => {
    process.env['TZ'] = zone;
    expect(formatCalendarDate('2026-01-01')).toBe('January 1, 2026');
    expect(formatCalendarDate('2026-12-31')).toBe('December 31, 2026');
    expect(formatCalendarDate('2024-02-29')).toBe('February 29, 2024');
    expect(formatCalendarDate('2026-03-08')).toBe('March 8, 2026');
  });

  it('shows an instant in Indiana time: the previous evening for early UTC hours, the same day later', () => {
    expect(formatCalendarDate('2026-10-01T03:30:00.000Z')).toBe('September 30, 2026');
    expect(formatCalendarDate('2026-10-01T04:00:00.000Z')).toBe('October 1, 2026');
    expect(formatCalendarDate('2026-01-01T04:59:59.000Z')).toBe('December 31, 2025');
    expect(formatCalendarDate('2026-01-01T05:00:00.000Z')).toBe('January 1, 2026');
  });

  it('follows daylight saving: the spring-forward and fall-back hours', () => {
    // 2026-03-08: 2:00 EST becomes 3:00 EDT at 07:00Z.
    expect(formatDisplayTime('2026-03-08T06:59:59.000Z')).toBe('1:59 AM');
    expect(formatDisplayTime('2026-03-08T07:00:00.000Z')).toBe('3:00 AM');
    // 2026-11-01: 2:00 EDT becomes 1:00 EST at 06:00Z.
    expect(formatDisplayTime('2026-11-01T05:59:00.000Z')).toBe('1:59 AM');
    expect(formatDisplayTime('2026-11-01T06:00:00.000Z')).toBe('1:00 AM');
    expect(formatDisplayTime('2026-07-04T16:00:00.000Z')).toBe('12:00 PM');
    expect(formatDisplayTime('2026-07-04T04:00:00.000Z')).toBe('12:00 AM');
    expect(formatDisplayTime('2026-01-15T17:34:00Z')).toBe('12:34 PM');
  });

  it('never returns the narrow no-break space', () => {
    expect(formatDisplayTime('2026-07-04T19:05:00.000Z')).not.toMatch(/\u202f/);
  });

  it.each([
    '2025-02-30',
    '2100-02-29',
    '2026-13-01',
    '2026-00-10',
    '2026-04-31',
    '2026-1-1',
    '26-01-01',
    '2026-01-01 ',
    '',
    'today',
    '2026-01-01T00:00:00',
    '2026-01-01T00:00:00+00:00',
    '2026-02-30T10:00:00.000Z',
    '2026-01-01t10:00:00z',
  ])('throws RangeError on %j', (value) => {
    expect(() => formatCalendarDate(value)).toThrow(RangeError);
  });

  it.each([
    '2026-01-01',
    '2026-01-01T10:00:00',
    '2026-01-01T10:00:00+05:00',
    'nope',
    '',
    '2026-02-30T10:00:00.000Z',
  ])('formatDisplayTime throws RangeError on %j', (value) => {
    expect(() => formatDisplayTime(value)).toThrow(RangeError);
  });
});
