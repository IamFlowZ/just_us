import { describe, expect, it } from 'vitest';
import { todayInIndiana } from './build-date.js';

describe('todayInIndiana', () => {
  it('is still the previous day in Indiana until 05:00 UTC in winter (EST, UTC-5)', () => {
    expect(todayInIndiana(new Date('2027-01-03T04:59:59.999Z'))).toBe('2027-01-02');
    expect(todayInIndiana(new Date('2027-01-03T05:00:00.000Z'))).toBe('2027-01-03');
  });

  it('follows daylight saving time in summer (EDT, UTC-4)', () => {
    expect(todayInIndiana(new Date('2026-07-04T03:59:00.000Z'))).toBe('2026-07-03');
    expect(todayInIndiana(new Date('2026-07-04T04:00:00.000Z'))).toBe('2026-07-04');
  });

  it('pads month and day to two digits', () => {
    expect(todayInIndiana(new Date('2026-03-05T17:00:00.000Z'))).toBe('2026-03-05');
  });

  it('throws on an invalid Date', () => {
    expect(() => todayInIndiana(new Date('not a date'))).toThrow(RangeError);
  });
});
