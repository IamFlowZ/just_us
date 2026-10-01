import { describe, expect, it } from 'vitest';
import { parseSenateTimestamp } from './senate-timestamp.js';

function parsed(text: string): { readonly calendarDate: string; readonly instant: string } {
  const result = parseSenateTimestamp(text);
  if (!result.ok) {
    throw new Error(`expected ok for ${text}, got ${result.error.reason}`);
  }
  return { calendarDate: result.value.calendarDate, instant: result.value.instant.toISOString() };
}

function reason(text: string): string {
  const result = parseSenateTimestamp(text);
  if (result.ok) {
    throw new Error(`expected an error for ${text}`);
  }
  return result.error.reason;
}

describe('parseSenateTimestamp', () => {
  it('reads vote 244 as Eastern daylight time', () => {
    expect(parsed('September 24, 2026,  01:45 PM')).toEqual({
      calendarDate: '2026-09-24',
      instant: '2026-09-24T17:45:00.000Z',
    });
  });

  it('accepts one or two spaces after the year comma and stray whitespace', () => {
    expect(parsed('September 24, 2026, 01:45 PM')).toEqual(parsed('September 24, 2026,  01:45 PM'));
    expect(parsed('  September 24, 2026,\n 01:45 PM ')).toEqual(
      parsed('September 24, 2026,  01:45 PM'),
    );
  });

  it('converts the 12-hour clock', () => {
    expect(parsed('January 15, 2026,  12:05 AM').instant).toBe('2026-01-15T05:05:00.000Z');
    expect(parsed('January 15, 2026,  12:30 PM').instant).toBe('2026-01-15T17:30:00.000Z');
    expect(parsed('August 8, 2026,  03:37 AM').instant).toBe('2026-08-08T07:37:00.000Z');
  });

  it('keeps the printed calendar date for a late-evening vote', () => {
    expect(parsed('January 24, 2025,  08:57 PM')).toEqual({
      calendarDate: '2025-01-24',
      instant: '2025-01-25T01:57:00.000Z',
    });
  });

  it('reads a January vote in the next calendar year (116-2-292)', () => {
    expect(parsed('January 1, 2021,  01:38 PM').instant).toBe('2021-01-01T18:38:00.000Z');
  });

  it('returns typed errors', () => {
    expect(reason('February 30, 2026,  01:00 PM')).toBe('invalid-calendar-date');
    expect(reason('September 24, 2026,  13:00 PM')).toBe('invalid-clock-time');
    expect(reason('September 24, 2026,  00:30 AM')).toBe('invalid-clock-time');
    expect(reason('September 24, 2026,  01:60 PM')).toBe('invalid-clock-time');
    expect(reason('Sept 24, 2026,  01:45 PM')).toBe('unknown-month');
    expect(reason('2026-09-24T13:45')).toBe('unrecognized-format');
    expect(reason('')).toBe('unrecognized-format');
  });
});
