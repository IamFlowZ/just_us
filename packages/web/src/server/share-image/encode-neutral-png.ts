/**
 * SVG to an 8-bit greyscale PNG, the only importer of sharp (M2-29 §3.3). Greyscale without a palette
 * is the encoding that gave the same bytes on macOS and in the jobs image; palette PNGs did not (F1,
 * F2). Every colour used is neutral, so nothing is lost. Build time only.
 */
import sharp from 'sharp';
import { SHARE_COLOURS } from '../share/share-cards.js';

const MAXIMUM_COMPRESSION_LEVEL = 9;

export interface ImageSize {
  readonly width: number;
  readonly height: number;
}

/** Draws `svg` at `size` on paper. Rejects with sharp's error when the SVG cannot be parsed. */
export async function encodeNeutralPng(
  svg: string,
  size: ImageSize,
): Promise<Uint8Array<ArrayBuffer>> {
  const png = await sharp(Buffer.from(svg))
    .resize(size.width, size.height, { fit: 'fill' })
    .flatten({ background: SHARE_COLOURS.paper })
    .toColourspace('b-w')
    .png({ compressionLevel: MAXIMUM_COMPRESSION_LEVEL, palette: false })
    .toBuffer();
  return new Uint8Array(png);
}
