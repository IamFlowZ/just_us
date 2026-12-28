/**
 * The site's mark as SVG (M2-29 §3.4): lowercase "ju" in the body font, near-black on white, centred by
 * its ink. A stand-in until there is a logo. Pure.
 */
import { SITE_NAME } from '../document-title.js';
import { SHARE_COLOURS } from '../share/share-cards.js';
import type { GlyphOutliner } from './glyph-outlines.js';

export const MONOGRAM_TEXT = 'ju';
/** The drawing's own units; every icon size is scaled from it. */
export const MONOGRAM_VIEW_BOX_SIZE = 512;

/** Pure. `inkFraction`: the taller side of the ink as a share of the square. */
export function renderMonogramSvg(outliner: GlyphOutliner, inkFraction: number): string {
  if (!(inkFraction > 0 && inkFraction <= 1)) {
    throw new RangeError(`inkFraction must be above 0 and at most 1, got ${inkFraction}`);
  }
  const ink = outliner.measure(MONOGRAM_TEXT);
  const inkWidth = ink.maxX - ink.minX;
  const inkHeight = ink.maxY - ink.minY;
  const pixelsPerUnit = (inkFraction * MONOGRAM_VIEW_BOX_SIZE) / Math.max(inkWidth, inkHeight);
  const { svgPath } = outliner.outline({
    text: MONOGRAM_TEXT,
    fontSizePixels: pixelsPerUnit * outliner.unitsPerEm,
    x: (MONOGRAM_VIEW_BOX_SIZE - inkWidth * pixelsPerUnit) / 2 - ink.minX * pixelsPerUnit,
    baselineY: (MONOGRAM_VIEW_BOX_SIZE + inkHeight * pixelsPerUnit) / 2 + ink.minY * pixelsPerUnit,
    fill: SHARE_COLOURS.ink,
  });
  const size = MONOGRAM_VIEW_BOX_SIZE;
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}">`,
    `<title>${SITE_NAME}</title>`,
    `<rect width="${size}" height="${size}" fill="${SHARE_COLOURS.paper}"/>`,
    svgPath,
    '</svg>',
  ].join('');
}
