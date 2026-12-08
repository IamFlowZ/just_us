import { describe, expect, it } from 'vitest';
import { formatDisplayDate, toDataFreshness, toDateTimeAttribute } from './data-freshness.js';

describe('toDataFreshness', () => {
  it('maps no successful run to never-loaded', () => {
    expect(toDataFreshness({ lastFinishedAt: null })).toEqual({ kind: 'never-loaded' });
  });

  it('maps the latest finish time to loaded', () => {
    const finishedAt = new Date('2026-11-15T14:30:00.000Z');
    expect(toDataFreshness({ lastFinishedAt: finishedAt })).toEqual({
      kind: 'loaded',
      lastSuccessfulRunFinishedAt: finishedAt,
    });
  });
});

describe('formatDisplayDate', () => {
  it('writes a long US date', () => {
    expect(formatDisplayDate(new Date('2026-11-15T14:30:00.000Z'))).toBe('November 15, 2026');
  });

  it('uses Indiana time: 02:00 UTC on Nov 16 is still Nov 15 in Indianapolis', () => {
    expect(formatDisplayDate(new Date('2026-11-16T02:00:00.000Z'))).toBe('November 15, 2026');
  });
});

describe('toDateTimeAttribute', () => {
  it('is the ISO instant', () => {
    expect(toDateTimeAttribute(new Date('2026-11-15T14:30:00.000Z'))).toBe(
      '2026-11-15T14:30:00.000Z',
    );
  });
});
