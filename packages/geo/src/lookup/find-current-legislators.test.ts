import { describe, expect, it } from 'vitest';
import { assertCalendarDate } from './find-current-legislators.js';

describe('assertCalendarDate', () => {
  it.each(['2026-09-27', '2024-02-29', '2027-01-02'])('accepts %s', (value) => {
    expect(() => assertCalendarDate(value, 'asOfDate')).not.toThrow();
  });

  it.each([
    '2026-02-30',
    '2025-02-29',
    '2026-13-01',
    '2026-9-27',
    '2026-09-27T00:00:00Z',
    '',
    'today',
  ])('rejects %j with a RangeError naming the argument', (value) => {
    expect(() => assertCalendarDate(value, 'asOfDate')).toThrow(RangeError);
    expect(() => assertCalendarDate(value, 'asOfDate')).toThrow(/^asOfDate must be/);
  });
});
