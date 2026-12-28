/** The committed icon set (M2-29 T9): equal to a fresh render, valid, and safe to crop to a circle. */
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { readIcoPngSize, readPngSize } from '../../../scripts/check-share-assets.js';
import { FAVICON_FILE, ICON_INK_FRACTIONS, PNG_ICON_FILES } from '../share/site-icon-files.js';
import { encodeIco } from './encode-ico.js';
import { loadBodyFontOutliner } from './glyph-outlines.js';
import { MONOGRAM_VIEW_BOX_SIZE, renderMonogramSvg } from './monogram-svg.js';
import { renderSiteIcons } from './render-site-icons.js';

const PUBLIC_DIRECTORY = fileURLToPath(new URL('../../../public/', import.meta.url));
const readCommitted = (fileName: string): Buffer => readFileSync(`${PUBLIC_DIRECTORY}${fileName}`);
/** Android may crop a maskable icon to a circle of this share of its width. */
const MASKABLE_SAFE_DIAMETER = 0.8;
/** Below this grey a pixel is ink, not its soft edge. */
const INK_THRESHOLD = 200;

describe('the committed icon set', () => {
  it('equals a fresh render (run `just web-icons` after changing the mark)', async () => {
    const rendered = await renderSiteIcons(loadBodyFontOutliner());
    expect(readdirSync(PUBLIC_DIRECTORY).toSorted()).toEqual([...rendered.keys()].toSorted());
    for (const [fileName, bytes] of rendered) {
      expect(Buffer.compare(readCommitted(fileName), bytes), fileName).toBe(0);
    }
  });

  it.each(PNG_ICON_FILES)(
    '$fileName is a $sizePixels px square PNG',
    ({ fileName, sizePixels }) => {
      expect(readPngSize(readCommitted(fileName))).toEqual({
        width: sizePixels,
        height: sizePixels,
      });
    },
  );

  it('favicon.ico holds one 32 px PNG', () => {
    expect(readIcoPngSize(readCommitted(FAVICON_FILE.fileName))).toEqual({ width: 32, height: 32 });
  });

  it.each(PNG_ICON_FILES.filter((file) => file.inkFraction === ICON_INK_FRACTIONS.masked))(
    '$fileName keeps every inked pixel inside the circle a launcher may crop to',
    async ({ fileName, sizePixels }) => {
      const { data, info } = await sharp(readCommitted(fileName))
        .extractChannel(0)
        .raw()
        .toBuffer({ resolveWithObject: true });
      const centre = (sizePixels - 1) / 2;
      const distances = [...data].flatMap((grey, index) =>
        grey < INK_THRESHOLD
          ? [Math.hypot((index % info.width) - centre, Math.floor(index / info.width) - centre)]
          : [],
      );
      expect(distances.length).toBeGreaterThan(0);
      expect(distances.reduce((largest, distance) => Math.max(largest, distance), 0)).toBeLessThan(
        (sizePixels * MASKABLE_SAFE_DIAMETER) / 2,
      );
    },
  );
});

describe('encodeIco', () => {
  it('writes the directory and one entry before the PNG, little-endian', () => {
    const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47]);
    expect([...encodeIco(png, 32)]).toEqual([
      ...[0, 0, 1, 0, 1, 0],
      ...[32, 32, 0, 0, 1, 0, 8, 0, 4, 0, 0, 0, 22, 0, 0, 0],
      ...png,
    ]);
  });
});

describe('renderMonogramSvg', () => {
  it('centres the ink and scales its taller side to the fraction', () => {
    const outliner = loadBodyFontOutliner();
    const svg = renderMonogramSvg(outliner, 0.5);
    const ink = outliner.measure('ju');
    expect(ink.maxY - ink.minY).toBeGreaterThan(ink.maxX - ink.minX);
    // The lowest point of the j's tail sits a quarter of the square above the bottom edge.
    const ys = [...svg.matchAll(/[ML]-?[\d.]+ (-?[\d.]+)/g)].map((match) => Number(match[1]));
    expect(Math.max(...ys)).toBeCloseTo(MONOGRAM_VIEW_BOX_SIZE * 0.75, 0);
  });

  it.each([0, -1, 1.1, Number.NaN])('refuses the fraction %s', (fraction) => {
    expect(() => renderMonogramSvg(loadBodyFontOutliner(), fraction)).toThrow(RangeError);
  });
});
