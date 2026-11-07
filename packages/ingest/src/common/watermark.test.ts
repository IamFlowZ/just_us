import { describe, expect, it } from 'vitest';
import {
  earliestHoldAt,
  foldWatermark,
  MAX_WATERMARK_HOLD_AGE_MS,
  partitionWatermarkHolds,
  resolveSince,
  WATERMARK_OVERLAP_MS,
  type WatermarkHold,
} from './watermark.js';

const at = (iso: string): Date => new Date(iso);

describe('resolveSince', () => {
  it('pins the overlap at exactly one day', () => {
    expect(WATERMARK_OVERLAP_MS).toBe(86_400_000);
  });

  it('prefers an explicit --since', () => {
    expect(
      resolveSince({
        explicitSince: at('2026-09-01T00:00:00Z'),
        lastSuccessfulWatermark: at('2026-09-20T00:00:00Z'),
      }),
    ).toEqual(at('2026-09-01T00:00:00Z'));
  });

  it('defaults to the last watermark minus one day', () => {
    expect(
      resolveSince({
        explicitSince: undefined,
        lastSuccessfulWatermark: at('2026-09-20T06:00:00Z'),
      }),
    ).toEqual(at('2026-09-19T06:00:00Z'));
  });

  it('is undefined on a first run', () => {
    expect(
      resolveSince({ explicitSince: undefined, lastSuccessfulWatermark: null }),
    ).toBeUndefined();
  });
});

describe('foldWatermark', () => {
  it('takes the max of previous and seen', () => {
    expect(
      foldWatermark({
        previous: at('2026-09-20T00:00:00Z'),
        seen: [at('2026-09-19T00:00:00Z'), at('2026-09-21T00:00:00Z')],
        holds: [],
      }),
    ).toEqual(at('2026-09-21T00:00:00Z'));
  });

  it('never moves backwards without a hold', () => {
    expect(
      foldWatermark({
        previous: at('2026-09-20T00:00:00Z'),
        seen: [at('2026-09-01T00:00:00Z')],
        holds: [],
      }),
    ).toEqual(at('2026-09-20T00:00:00Z'));
  });

  it('is held at the earliest failed item', () => {
    expect(
      foldWatermark({
        previous: at('2026-09-20T00:00:00Z'),
        seen: [at('2026-09-21T00:00:00Z')],
        holds: [at('2026-09-20T12:00:00Z'), at('2026-09-19T00:00:00Z')],
      }),
    ).toEqual(at('2026-09-19T00:00:00Z'));
  });

  it('is null with nothing seen, and the hold itself with only holds', () => {
    expect(foldWatermark({ previous: null, seen: [], holds: [] })).toBeNull();
    expect(
      foldWatermark({ previous: null, seen: [], holds: [at('2026-09-19T00:00:00Z')] }),
    ).toEqual(at('2026-09-19T00:00:00Z'));
  });

  it('reproduces the design §4.6 worked example', () => {
    // Run A: first run, watermark = runStart.
    const runA = foldWatermark({ previous: null, seen: [at('2026-09-20T06:00:00Z')], holds: [] });
    expect(runA).toEqual(at('2026-09-20T06:00:00Z'));
    // Run B: since = A − 1 day; latest listed date 09-21; H.R. 1234 (listed 09-20) fails.
    expect(resolveSince({ explicitSince: undefined, lastSuccessfulWatermark: runA })).toEqual(
      at('2026-09-19T06:00:00Z'),
    );
    const runB = foldWatermark({
      previous: runA,
      seen: [at('2026-09-21T00:00:00Z'), at('2026-09-20T00:00:00Z')],
      holds: [at('2026-09-20T00:00:00Z')],
    });
    expect(runB).toEqual(at('2026-09-20T00:00:00Z'));
    // Run C: the window re-covers the failed bill; it succeeds.
    expect(resolveSince({ explicitSince: undefined, lastSuccessfulWatermark: runB })).toEqual(
      at('2026-09-19T00:00:00Z'),
    );
    expect(
      foldWatermark({ previous: runB, seen: [at('2026-09-22T00:00:00Z')], holds: [] }),
    ).toEqual(at('2026-09-22T00:00:00Z'));
  });
});

describe('foldWatermark: cases merged from the Senate and Indiana copies (M1-08)', () => {
  const W = new Date('2026-09-24T19:16:59Z');
  const later = new Date('2026-09-26T00:00:00Z');

  it('keeps the base when every hold is later', () => {
    expect(
      foldWatermark({ previous: W, seen: [], holds: [new Date('2027-01-01T00:00:00Z')] }),
    ).toEqual(W);
  });

  it('a hold below the previous watermark still wins (Indiana: the window must re-cover a failed bill)', () => {
    const early = new Date('2026-07-09T05:11:03.818Z');
    expect(foldWatermark({ previous: W, seen: [later], holds: [early] })).toEqual(early);
  });

  it('folds thousands of instants without an argument-count ceiling', () => {
    const many = Array.from(
      { length: 200_000 },
      (_, index) => new Date(Date.UTC(2026, 0, 1) + index),
    );
    expect(foldWatermark({ previous: null, seen: many, holds: [] })).toEqual(many.at(-1));
    expect(foldWatermark({ previous: null, seen: [], holds: many })).toEqual(many[0]);
  });
});

describe('partitionWatermarkHolds (P1: the 7-day hold cap)', () => {
  const NOW = new Date('2026-10-01T12:00:00Z');
  const hold = (key: string, at: Date): WatermarkHold => ({ key, at });
  const exactlySevenDays = new Date(NOW.getTime() - MAX_WATERMARK_HOLD_AGE_MS);

  it('pins the cap at seven days', () => {
    expect(MAX_WATERMARK_HOLD_AGE_MS).toBe(7 * 86_400_000);
  });

  it('keeps a hold exactly seven days old active, and expires one a millisecond older', () => {
    const atCap = hold('119-hr-1', exactlySevenDays);
    const past = hold('119-hr-2', new Date(exactlySevenDays.getTime() - 1));
    const fresh = hold('119-hr-3', new Date('2026-09-30T00:00:00Z'));
    expect(partitionWatermarkHolds([atCap, past, fresh], NOW)).toEqual({
      active: [atCap, fresh],
      expired: [past],
    });
  });

  it('a hold in the future (a clock skew) stays active', () => {
    const future = hold('k', new Date('2026-10-05T00:00:00Z'));
    expect(partitionWatermarkHolds([future], NOW)).toEqual({ active: [future], expired: [] });
  });

  it('with every hold expired, the fold equals the unheld base', () => {
    const previous = new Date('2026-09-28T00:00:00Z');
    const seen = [new Date('2026-09-30T00:00:00Z')];
    const { active, expired } = partitionWatermarkHolds(
      [hold('a', new Date('2026-03-10T04:00:00Z')), hold('b', new Date('2026-06-24T00:00:00Z'))],
      NOW,
    );
    expect(active).toEqual([]);
    expect(expired.map((entry) => entry.key)).toEqual(['a', 'b']);
    expect(foldWatermark({ previous, seen, holds: active.map((entry) => entry.at) })).toEqual(
      foldWatermark({ previous, seen, holds: [] }),
    );
  });

  it('takes a custom positive cap', () => {
    const recent = hold('k', new Date(NOW.getTime() - 1_000));
    expect(partitionWatermarkHolds([recent], NOW, 500).expired).toEqual([recent]);
    expect(partitionWatermarkHolds([recent], NOW, 1_000).active).toEqual([recent]);
  });

  it('rejects invalid input as a programmer error', () => {
    expect(() => partitionWatermarkHolds([], new Date(Number.NaN))).toThrow(RangeError);
    expect(() => partitionWatermarkHolds([], NOW, 0)).toThrow(RangeError);
    expect(() => partitionWatermarkHolds([], NOW, -1)).toThrow(RangeError);
    expect(() => partitionWatermarkHolds([], NOW, 1.5)).toThrow(RangeError);
    expect(() => partitionWatermarkHolds([hold('bad', new Date(Number.NaN))], NOW)).toThrow(
      RangeError,
    );
  });
});

describe('earliestHoldAt (M1-12)', () => {
  it('is the earliest instant among the holds, null for none', () => {
    expect(earliestHoldAt([])).toBeNull();
    expect(
      earliestHoldAt([
        { key: 'b', at: at('2026-09-22T04:00:00Z') },
        { key: 'a', at: at('2026-09-20T04:00:00Z') },
        { key: 'c', at: at('2026-09-21T04:00:00Z') },
      ]),
    ).toEqual(at('2026-09-20T04:00:00Z'));
  });
});
