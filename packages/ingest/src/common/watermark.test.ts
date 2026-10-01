import { describe, expect, it } from 'vitest';
import { foldWatermark, resolveSince, WATERMARK_OVERLAP_MS } from './watermark.js';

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
