/**
 * One card image as SVG (M2-29 §3.3): the wordmark, what kind of page it is, and the site's host, in
 * neutral ink on paper. All text is outlined, so no font is needed to draw it. Pure.
 */
import { SITE_NAME } from '../document-title.js';
import { ShareImageTextError } from '../errors.js';
import { SHARE_COLOURS, SHARE_IMAGE_SIZE } from '../share/share-cards.js';
import type { GlyphOutliner, PositionedText } from './glyph-outlines.js';

const LEFT_EDGE = 80;
/** The image's width less the same margin on both sides. */
export const MAX_SHARE_LINE_WIDTH = SHARE_IMAGE_SIZE.width - 2 * LEFT_EDGE;

const WORDMARK_LINE = { fontSizePixels: 136, baselineY: 250, fill: SHARE_COLOURS.ink } as const;
const LABEL_LINE = { fontSizePixels: 64, baselineY: 380, fill: SHARE_COLOURS.ink } as const;
const HOST_LINE = { fontSizePixels: 40, baselineY: 550, fill: SHARE_COLOURS.mutedInk } as const;

export interface ShareImageContent {
  readonly label: string;
  /** 'just-us.fyi' */
  readonly siteHost: string;
}

/**
 * Pure. A host wider than MAX_SHARE_LINE_WIDTH (a cloud provider's long machine name) is left off the
 * card: `og:url` still carries it, and it must not stop a release. Throws ShareImageTextError when a
 * character has no glyph, or when the wordmark or label, which are our own copy, is too wide.
 */
export function renderShareImageSvg(outliner: GlyphOutliner, content: ShareImageContent): string {
  const ownLines: readonly PositionedText[] = [
    { ...WORDMARK_LINE, x: LEFT_EDGE, text: SITE_NAME },
    { ...LABEL_LINE, x: LEFT_EDGE, text: content.label },
  ];
  const ownPaths = ownLines.map((line) => {
    const { svgPath, widthPixels } = outliner.outline(line);
    if (widthPixels > MAX_SHARE_LINE_WIDTH) {
      throw new ShareImageTextError(
        line.text,
        `it is ${Math.ceil(widthPixels)} px wide and the card holds ${MAX_SHARE_LINE_WIDTH} px`,
      );
    }
    return svgPath;
  });
  const host = outliner.outline({ ...HOST_LINE, x: LEFT_EDGE, text: content.siteHost });
  const hostPaths = host.widthPixels > MAX_SHARE_LINE_WIDTH ? [] : [host.svgPath];
  const { width, height } = SHARE_IMAGE_SIZE;
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`,
    `<rect width="${width}" height="${height}" fill="${SHARE_COLOURS.paper}"/>`,
    ...ownPaths,
    ...hostPaths,
    '</svg>',
  ].join('');
}
