import { describe, expect, it } from 'vitest';
import {
  compositeOver,
  contrastRatio,
  isInsideSrgbGamut,
  parseOklchToRgb,
  UnparseableColourError,
} from './oklch-contrast.js';

const WHITE = 'oklch(1 0 0)';
const BLACK = 'oklch(0 0 0)';
/** #767676, the classic "lightest grey that passes AA on white" (4.54:1), expressed in oklch. */
const GREY_767676 = 'oklch(0.565836 0 0)';

describe('contrastRatio (WCAG 2.x)', () => {
  it('gives 21 for black on white and 1 for a colour on itself', () => {
    expect(contrastRatio(BLACK, WHITE)).toBeCloseTo(21, 5);
    expect(contrastRatio(WHITE, WHITE)).toBeCloseTo(1, 5);
  });

  it('matches the published 4.54:1 for #767676 on white', () => {
    expect(contrastRatio(GREY_767676, WHITE)).toBeCloseTo(4.54, 2);
  });

  it('is symmetric in its two colours', () => {
    expect(contrastRatio(WHITE, GREY_767676)).toBeCloseTo(contrastRatio(GREY_767676, WHITE), 10);
  });

  it('composites a translucent foreground over the background first', () => {
    // Black at 50% over white paints mid grey (#808080, 3.95:1), far below black's 21:1.
    expect(contrastRatio(BLACK, WHITE, 0.5)).toBeCloseTo(3.95, 1);
    expect(contrastRatio(BLACK, WHITE, 0.5)).toBeLessThan(contrastRatio(BLACK, WHITE));
  });

  it('rejects an alpha outside (0, 1]', () => {
    expect(() => contrastRatio(BLACK, WHITE, 0)).toThrow(RangeError);
    expect(() => contrastRatio(BLACK, WHITE, 1.5)).toThrow(RangeError);
    expect(() => contrastRatio(BLACK, WHITE, Number.NaN)).toThrow(RangeError);
  });
});

describe('compositeOver', () => {
  it('returns the background at alpha 0+ and the foreground at alpha 1', () => {
    const black = parseOklchToRgb(BLACK);
    const white = parseOklchToRgb(WHITE);
    expect(compositeOver(black, white, 1)).toMatchObject({ r: 0, g: 0, b: 0 });
    const half = compositeOver(black, white, 0.5);
    expect(half.r).toBeCloseTo(0.5, 5);
  });
});

describe('isInsideSrgbGamut', () => {
  it('accepts greys and a moderate blue, rejects a chroma sRGB cannot show', () => {
    expect(isInsideSrgbGamut(WHITE)).toBe(true);
    expect(isInsideSrgbGamut(BLACK)).toBe(true);
    expect(isInsideSrgbGamut('oklch(0.48 0.17 260)')).toBe(true);
    expect(isInsideSrgbGamut('oklch(0.7 0.4 150)')).toBe(false);
  });

  it('throws on a string that is not a colour', () => {
    expect(() => parseOklchToRgb('oklch(not a colour)')).toThrow(UnparseableColourError);
  });
});
