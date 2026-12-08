/**
 * WCAG 2.x contrast for oklch tokens, through culori's oklch → sRGB conversion. Pure: no DOM.
 */
import { converter, type Rgb, wcagContrast } from 'culori';
import type { OklchColour } from './design-tokens.js';

const toRgb = converter('rgb');

/** sRGB channels may overshoot [0, 1] by this much from floating-point error and still count as in gamut. */
export const SRGB_GAMUT_TOLERANCE = 1e-4;

/** Thrown for a string culori cannot parse as a colour: a typo in a token is a programmer error. */
export class UnparseableColourError extends Error {
  constructor(colour: string) {
    super(`not a parseable CSS colour: ${colour}`);
    this.name = 'UnparseableColourError';
  }
}

/** Parses an oklch() string into sRGB channels (unclamped, so gamut checks can see overshoot). */
export function parseOklchToRgb(colour: OklchColour): Rgb {
  const rgb = toRgb(colour);
  if (rgb === undefined) {
    throw new UnparseableColourError(colour);
  }
  return rgb;
}

/** True when the colour converts to sRGB with every channel in [0, 1] within SRGB_GAMUT_TOLERANCE. */
export function isInsideSrgbGamut(colour: OklchColour): boolean {
  const { r, g, b } = parseOklchToRgb(colour);
  return [r, g, b].every(
    (channel) => channel >= -SRGB_GAMUT_TOLERANCE && channel <= 1 + SRGB_GAMUT_TOLERANCE,
  );
}

const clampUnit = (channel: number): number => Math.min(1, Math.max(0, channel));

/**
 * The colour a browser paints for `foreground` at `alpha` over an opaque `background`: simple
 * source-over compositing on gamma-encoded sRGB channels, as CSS does by default.
 */
export function compositeOver(foreground: Rgb, background: Rgb, alpha: number): Rgb {
  const mix = (top: number, bottom: number): number =>
    clampUnit(top) * alpha + clampUnit(bottom) * (1 - alpha);
  return {
    mode: 'rgb',
    r: mix(foreground.r, background.r),
    g: mix(foreground.g, background.g),
    b: mix(foreground.b, background.b),
  };
}

/** WCAG 2.x contrast of two in-gamut colours, the foreground alpha-composited over the background first. */
export function contrastRatio(
  foreground: OklchColour,
  background: OklchColour,
  foregroundAlpha = 1,
): number {
  if (!(foregroundAlpha > 0 && foregroundAlpha <= 1)) {
    throw new RangeError(`foregroundAlpha must be in (0, 1], got ${foregroundAlpha}`);
  }
  const backgroundRgb = parseOklchToRgb(background);
  const paintedForeground = compositeOver(
    parseOklchToRgb(foreground),
    backgroundRgb,
    foregroundAlpha,
  );
  return wcagContrast(paintedForeground, {
    mode: 'rgb',
    r: clampUnit(backgroundRgb.r),
    g: clampUnit(backgroundRgb.g),
    b: clampUnit(backgroundRgb.b),
  });
}
