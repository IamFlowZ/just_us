/** One card image, from its text to PNG bytes: what the endpoint serves and the hash test records. */
import { SHARE_IMAGE_SIZE } from '../share/share-cards.js';
import { encodeNeutralPng } from './encode-neutral-png.js';
import type { GlyphOutliner } from './glyph-outlines.js';
import { renderShareImageSvg, type ShareImageContent } from './share-image-svg.js';

/** Throws ShareImageTextError when the text cannot be drawn; the build then stops. */
export async function renderShareImage(
  outliner: GlyphOutliner,
  content: ShareImageContent,
): Promise<Uint8Array<ArrayBuffer>> {
  return encodeNeutralPng(renderShareImageSvg(outliner, content), SHARE_IMAGE_SIZE);
}
