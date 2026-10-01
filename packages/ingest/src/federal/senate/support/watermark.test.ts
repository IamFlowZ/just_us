import { describe, expect, it } from 'vitest';
import { foldWatermark, resolveSince, WATERMARK_OVERLAP_MS } from './watermark.js';

const W = new Date('2026-09-24T19:16:59Z');

describe('resolveSince', () => {
  it('prefers the explicit --since', () => {
    const explicit = new Date('2025-01-01T00:00:00Z');
    expect(resolveSince({ explicitSince: explicit, lastSuccessfulWatermark: W })).toBe(explicit);
  });

  it('defaults to the watermark minus exactly one day', () => {
    expect(resolveSince({ explicitSince: undefined, lastSuccessfulWatermark: W })?.getTime()).toBe(
      W.getTime() - WATERMARK_OVERLAP_MS,
    );
  });

  it('is undefined on a first run', () => {
    expect(
      resolveSince({ explicitSince: undefined, lastSuccessfulWatermark: null }),
    ).toBeUndefined();
  });
});

describe('foldWatermark', () => {
  const earlier = new Date('2026-09-20T00:00:00Z');
  const later = new Date('2026-09-26T00:00:00Z');

  it('takes the max of previous and seen', () => {
    expect(foldWatermark({ previous: W, seen: [earlier], holds: [] })).toEqual(W);
    expect(foldWatermark({ previous: W, seen: [later], holds: [] })).toEqual(later);
    expect(foldWatermark({ previous: null, seen: [earlier, later], holds: [] })).toEqual(later);
  });

  it('is null with nothing to fold', () => {
    expect(foldWatermark({ previous: null, seen: [], holds: [] })).toBeNull();
  });

  it('is pulled back to the lowest hold', () => {
    expect(foldWatermark({ previous: W, seen: [later], holds: [later, earlier] })).toEqual(earlier);
    expect(foldWatermark({ previous: null, seen: [], holds: [earlier] })).toEqual(earlier);
  });

  it('keeps the base when every hold is later', () => {
    expect(
      foldWatermark({ previous: W, seen: [], holds: [new Date('2027-01-01T00:00:00Z')] }),
    ).toEqual(W);
  });
});
