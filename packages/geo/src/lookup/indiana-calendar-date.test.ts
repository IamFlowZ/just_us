import { describe, expect, it } from 'vitest';
import { indianaCalendarDate } from './indiana-calendar-date.js';

describe('indianaCalendarDate', () => {
  it.each([
    ['2026-11-04T04:30:00Z', '2026-11-03', 'EST: 23:30 on election night is still Nov 3'],
    ['2026-11-04T05:00:00Z', '2026-11-04', 'EST: midnight, new state legislators take office'],
    ['2026-07-01T03:59:00Z', '2026-06-30', 'EDT: 23:59 the evening before'],
    ['2026-07-01T04:00:00Z', '2026-07-01', 'EDT: midnight'],
    ['2027-01-03T17:00:00Z', '2027-01-03', 'noon on the day the 120th Congress convenes'],
    ['2026-09-27T15:00:00Z', '2026-09-27', 'the tests’ fixed instant'],
  ])('%s → %s (%s)', (instant, expected) => {
    expect(indianaCalendarDate(Date.parse(instant))).toBe(expected);
  });

  it('pads the month and day', () => {
    expect(indianaCalendarDate(Date.parse('2027-01-05T12:00:00Z'))).toBe('2027-01-05');
  });

  it('rejects a non-finite instant', () => {
    expect(() => indianaCalendarDate(Number.NaN)).toThrow(RangeError);
    expect(() => indianaCalendarDate(Number.POSITIVE_INFINITY)).toThrow(RangeError);
  });
});
