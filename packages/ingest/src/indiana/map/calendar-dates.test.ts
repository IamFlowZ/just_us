import { describe, expect, it } from 'vitest';
import { addDays, isIsoDate, maxDate, minDate, toIndianaLocalDate } from './calendar-dates.js';

describe('isIsoDate', () => {
  it.each(['2026-02-28', '2028-02-29', '2026-12-31'])('accepts %s', (date) => {
    expect(isIsoDate(date)).toBe(true);
  });

  it.each([
    '2026-02-30',
    '2027-02-29',
    '2026-13-01',
    '2026-2-3',
    '2026-02-28T00:00:00Z',
    '',
    'Feb 24, 2026',
  ])('rejects %j', (date) => {
    expect(isIsoDate(date)).toBe(false);
  });
});

describe('addDays', () => {
  it.each([
    ['2026-12-31', 1, '2027-01-01'],
    ['2026-03-01', -1, '2026-02-28'],
    ['2028-02-28', 1, '2028-02-29'],
    ['2026-11-03', 61, '2027-01-03'],
    ['2026-09-27', 0, '2026-09-27'],
  ])('%s %+i → %s', (date, days, expected) => {
    expect(addDays(date, days)).toBe(expected);
  });

  it('throws for something that is not a calendar date', () => {
    expect(() => addDays('2026-02-30', 1)).toThrow(RangeError);
  });
});

describe('maxDate and minDate', () => {
  it('compare calendar dates', () => {
    expect(maxDate('2025-11-18', '2024-11-06')).toBe('2025-11-18');
    expect(minDate('2025-11-18', '2024-11-06')).toBe('2024-11-06');
    expect(maxDate('2026-11-04', '2026-11-04')).toBe('2026-11-04');
  });
});

describe('toIndianaLocalDate', () => {
  it.each([
    // EDT (UTC−4): the Indiana date lags UTC until 04:00Z.
    ['2026-09-21T02:00:00.000Z', '2026-09-20'],
    ['2026-09-21T03:59:59.999Z', '2026-09-20'],
    ['2026-09-21T04:00:00.000Z', '2026-09-21'],
    // EST (UTC−5): until 05:00Z.
    ['2026-12-15T04:59:59.000Z', '2026-12-14'],
    ['2026-12-15T05:00:00.000Z', '2026-12-15'],
    // A roll call's own instant: 11:35:46 EST on 2026-02-24.
    ['2026-02-24T16:35:46.000Z', '2026-02-24'],
  ])('%s → %s', (instant, date) => {
    expect(toIndianaLocalDate(new Date(instant))).toBe(date);
  });

  it('throws for an invalid Date', () => {
    expect(() => toIndianaLocalDate(new Date('not a date'))).toThrow(RangeError);
  });
});
