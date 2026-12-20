import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  DISPLAY_TIME_ZONE,
  formatCalendarDate,
  formatDisplayTime,
  toDisplayDate,
} from './calendar-dates.js';
import { formatDisplayDate } from './data-freshness.js';

/** Host zones at both ends of the UTC offset range: the formatted day must not move with them. */
const EXTREME_HOST_TIME_ZONES = ['Pacific/Kiritimati', 'America/Adak', 'UTC'] as const;

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('formatCalendarDate on a calendar date (IsoDate)', () => {
  it('writes a long US date', () => {
    expect(formatCalendarDate('2026-10-01')).toBe('October 1, 2026');
    expect(formatCalendarDate('2025-07-04')).toBe('July 4, 2025');
  });

  it.each(EXTREME_HOST_TIME_ZONES)('keeps the stored day under TZ=%s', (timeZone) => {
    vi.stubEnv('TZ', timeZone);
    expect(formatCalendarDate('2025-01-03')).toBe('January 3, 2025');
    expect(formatCalendarDate('2026-12-31')).toBe('December 31, 2026');
  });

  it.each(['2025-02-30', '2025-13-01', '2025-1-3', '', '2025-01-03 ', '20250103'])(
    'throws RangeError on %j',
    (value) => {
      expect(() => formatCalendarDate(value)).toThrow(RangeError);
    },
  );
});

describe('formatCalendarDate on an instant (IsoInstant)', () => {
  it('uses the Indiana day: 03:30 UTC on October 1 is still September 30 in Indianapolis', () => {
    expect(formatCalendarDate('2026-10-01T03:30:00.000Z')).toBe('September 30, 2026');
  });

  it('turns over at Indiana midnight, in daylight time (UTC−4) and standard time (UTC−5)', () => {
    expect(formatCalendarDate('2026-07-01T03:59:59.999Z')).toBe('June 30, 2026');
    expect(formatCalendarDate('2026-07-01T04:00:00.000Z')).toBe('July 1, 2026');
    expect(formatCalendarDate('2027-01-03T04:59:59.999Z')).toBe('January 2, 2027');
    expect(formatCalendarDate('2027-01-03T05:00:00.000Z')).toBe('January 3, 2027');
  });

  it('accepts an instant without milliseconds', () => {
    expect(formatCalendarDate('2026-11-15T14:30:00Z')).toBe('November 15, 2026');
  });

  it.each(EXTREME_HOST_TIME_ZONES)('does not depend on the host zone (TZ=%s)', (timeZone) => {
    vi.stubEnv('TZ', timeZone);
    expect(formatCalendarDate('2026-10-01T03:30:00.000Z')).toBe('September 30, 2026');
  });

  it.each([
    '2026-10-01T03:30:00.000+02:00',
    '2026-10-01T03:30:00',
    '2026-02-30T03:30:00.000Z',
    'not a date',
  ])('throws RangeError on %j', (value) => {
    expect(() => formatCalendarDate(value)).toThrow(RangeError);
  });
});

describe('formatDisplayTime', () => {
  it('writes the Indiana time of day with a plain space before AM/PM', () => {
    expect(formatDisplayTime('2026-03-25T19:22:00.000Z')).toBe('3:22 PM');
    expect(formatDisplayTime('2026-03-25T19:22:00.000Z')).not.toMatch(/\u202f/);
  });

  it('follows daylight saving time: 14:00 UTC is 10:00 AM in July and 9:00 AM in January', () => {
    expect(formatDisplayTime('2026-07-01T14:00:00.000Z')).toBe('10:00 AM');
    expect(formatDisplayTime('2027-01-04T14:00:00.000Z')).toBe('9:00 AM');
  });

  it('writes midnight and noon in Indiana as 12:00 AM and 12:00 PM', () => {
    expect(formatDisplayTime('2026-10-01T04:00:00.000Z')).toBe('12:00 AM');
    expect(formatDisplayTime('2026-10-01T16:00:00.000Z')).toBe('12:00 PM');
  });

  it.each(EXTREME_HOST_TIME_ZONES)('does not depend on the host zone (TZ=%s)', (timeZone) => {
    vi.stubEnv('TZ', timeZone);
    expect(formatDisplayTime('2026-03-25T19:22:00.000Z')).toBe('3:22 PM');
  });

  it.each(['2026-03-25', '15:22', '2026-03-25T19:22:00'])('throws RangeError on %j', (value) => {
    expect(() => formatDisplayTime(value)).toThrow(RangeError);
  });
});

describe('the footer formatter delegates to the shared module', () => {
  it('formats a Date as its Indiana day', () => {
    const instant = new Date('2026-11-16T02:00:00.000Z');
    expect(formatDisplayDate(instant)).toBe(formatCalendarDate(instant.toISOString()));
    expect(formatDisplayDate(instant)).toBe('November 15, 2026');
  });

  it('shows instants in Indiana time', () => {
    expect(DISPLAY_TIME_ZONE).toBe('America/Indiana/Indianapolis');
  });
});

describe('toDisplayDate', () => {
  it('pairs the stored day with its reading text (M2-07: H.R. 1 became law July 4, not July 3)', () => {
    vi.stubEnv('TZ', DISPLAY_TIME_ZONE);
    expect(toDisplayDate('2025-07-04')).toEqual({ iso: '2025-07-04', text: 'July 4, 2025' });
  });

  it('refuses an instant: a display date is a calendar day', () => {
    expect(() => toDisplayDate('2025-07-04T00:00:00.000Z')).toThrow(RangeError);
  });
});
