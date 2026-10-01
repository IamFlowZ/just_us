import { describe, expect, it } from 'vitest';
import { foldBillsWatermark } from './bills-watermark.js';

const EARLY = new Date('2026-07-09T05:11:03.818Z');
const PREVIOUS = new Date('2026-09-20T00:00:00.000Z');
const SEEN = new Date('2026-09-27T11:15:32.662Z');

describe('foldBillsWatermark', () => {
  it('advances to the latest instant seen, never below the previous watermark', () => {
    expect(
      foldBillsWatermark({ previous: PREVIOUS, seen: SEEN, oldestFailedUpdatedAt: null }),
    ).toEqual(SEEN);
    expect(
      foldBillsWatermark({ previous: SEEN, seen: PREVIOUS, oldestFailedUpdatedAt: null }),
    ).toEqual(SEEN);
    expect(
      foldBillsWatermark({ previous: null, seen: null, oldestFailedUpdatedAt: null }),
    ).toBeNull();
    expect(
      foldBillsWatermark({ previous: PREVIOUS, seen: null, oldestFailedUpdatedAt: null }),
    ).toEqual(PREVIOUS);
  });

  it('holds at the oldest failed bill, even below the previous watermark, so the next window covers it', () => {
    expect(
      foldBillsWatermark({ previous: PREVIOUS, seen: SEEN, oldestFailedUpdatedAt: EARLY }),
    ).toEqual(EARLY);
    const between = new Date('2026-09-25T00:00:00.000Z');
    expect(
      foldBillsWatermark({ previous: PREVIOUS, seen: SEEN, oldestFailedUpdatedAt: between }),
    ).toEqual(between);
    expect(
      foldBillsWatermark({ previous: null, seen: null, oldestFailedUpdatedAt: EARLY }),
    ).toEqual(EARLY);
  });

  it('a failure newer than everything reached does not advance the watermark', () => {
    const later = new Date('2026-09-28T00:00:00.000Z');
    expect(
      foldBillsWatermark({ previous: PREVIOUS, seen: SEEN, oldestFailedUpdatedAt: later }),
    ).toEqual(SEEN);
  });
});
