import { describe, expect, it } from 'vitest';
import { assignMenuVoteDates, parseVoteNumber } from './menu-dates.js';

describe('parseVoteNumber', () => {
  it('reads padded and unpadded numbers alike', () => {
    expect(parseVoteNumber('00244')).toBe(244);
    expect(parseVoteNumber('244')).toBe(244);
  });

  it('rejects 0 and non-digits as impossible states', () => {
    expect(() => parseVoteNumber('0')).toThrow(RangeError);
    expect(() => parseVoteNumber('00000')).toThrow(RangeError);
    expect(() => parseVoteNumber('')).toThrow(RangeError);
    expect(() => parseVoteNumber('12a')).toThrow(RangeError);
  });
});

describe('assignMenuVoteDates', () => {
  it('rolls the year over when the month drops (116-2 ran into January 2021)', () => {
    const result = assignMenuVoteDates(
      [
        { voteNumber: 292, dayMonth: '01-Jan' },
        { voteNumber: 290, dayMonth: '30-Dec' },
        { voteNumber: 291, dayMonth: '01-Jan' },
        { voteNumber: 1, dayMonth: '06-Jan' },
      ],
      2020,
    );
    expect(result.ok && Object.fromEntries(result.value)).toEqual({
      1: '2020-01-06',
      290: '2020-12-30',
      291: '2021-01-01',
      292: '2021-01-01',
    });
  });

  it('does not roll over within a year', () => {
    const result = assignMenuVoteDates(
      [
        { voteNumber: 9, dayMonth: '14-Jan' },
        { voteNumber: 50, dayMonth: '10-Mar' },
        { voteNumber: 244, dayMonth: '24-Sep' },
      ],
      2026,
    );
    expect(result.ok && [...result.value.values()]).toEqual([
      '2026-01-14',
      '2026-03-10',
      '2026-09-24',
    ]);
  });

  it('rejects impossible dates and unknown months', () => {
    const errorOf = (dayMonth: string, year: number): string | undefined => {
      const result = assignMenuVoteDates([{ voteNumber: 1, dayMonth }], year);
      return result.ok ? undefined : result.error.reason;
    };
    expect(errorOf('29-Feb', 2025)).toBe('invalid-calendar-date');
    expect(errorOf('29-Feb', 2024)).toBeUndefined();
    expect(errorOf('31-Apr', 2026)).toBe('invalid-calendar-date');
    expect(errorOf('24-Sept', 2026)).toBe('unknown-month');
    expect(errorOf('24Sep', 2026)).toBe('invalid-calendar-date');
  });

  it('reports the failing entry', () => {
    const result = assignMenuVoteDates([{ voteNumber: 7, dayMonth: '00-Jan' }], 2026);
    expect(result).toEqual({
      ok: false,
      error: { voteNumber: 7, dayMonth: '00-Jan', reason: 'invalid-calendar-date' },
    });
  });
});
