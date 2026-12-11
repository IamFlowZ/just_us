import { readFileSync } from 'node:fs';
import { join } from 'node:path';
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

describe('the recorded fixture (data-freshness-loaded.json)', () => {
  // Captured from `readDataFreshness` against the dev database as the web reader role on 2026-12-11;
  // page cards record their view-model fixtures the same way (design §8.3).
  const recorded = JSON.parse(
    readFileSync(join(import.meta.dirname, 'fixtures', 'data-freshness-loaded.json'), 'utf8'),
  ) as { readonly kind: string; readonly lastSuccessfulRunFinishedAt: string };

  it('is a loaded view model whose instant round-trips through the datetime attribute', () => {
    expect(recorded.kind).toBe('loaded');
    const instant = new Date(recorded.lastSuccessfulRunFinishedAt);
    expect(toDateTimeAttribute(instant)).toBe(recorded.lastSuccessfulRunFinishedAt);
  });

  it('renders in Indiana time: 03:34 UTC on Oct 2 is the evening of Oct 1 in Indianapolis', () => {
    expect(formatDisplayDate(new Date(recorded.lastSuccessfulRunFinishedAt))).toBe(
      'October 1, 2026',
    );
  });
});
