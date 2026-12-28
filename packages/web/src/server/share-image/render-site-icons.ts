/**
 * The full icon set and the web manifest as bytes by file name (M2-29 §3.4). `just web-icons` writes
 * them to public/, and a test proves the committed files equal a fresh render.
 */
import { SITE_NAME } from '../document-title.js';
import { SHARE_COLOURS, SHARE_IMAGE_CONTENT_TYPE } from '../share/share-cards.js';
import {
  FAVICON_FILE,
  ICON_INK_FRACTIONS,
  iconSizeText,
  PNG_ICON_FILES,
  SVG_ICON_FILE_NAME,
  WEB_MANIFEST_FILE_NAME,
} from '../share/site-icon-files.js';
import { encodeIco } from './encode-ico.js';
import { encodeNeutralPng } from './encode-neutral-png.js';
import type { GlyphOutliner } from './glyph-outlines.js';
import { renderMonogramSvg } from './monogram-svg.js';

/** Pure. `display: browser` because this is a website, not an installed app. */
export function renderWebManifest(): string {
  const manifest = {
    name: SITE_NAME,
    short_name: SITE_NAME,
    start_url: '/',
    display: 'browser',
    background_color: SHARE_COLOURS.paper,
    theme_color: SHARE_COLOURS.paper,
    icons: PNG_ICON_FILES.flatMap(({ fileName, sizePixels, manifestPurpose }) =>
      manifestPurpose === null
        ? []
        : [
            {
              src: `/${fileName}`,
              sizes: iconSizeText(sizePixels),
              type: SHARE_IMAGE_CONTENT_TYPE,
              purpose: manifestPurpose,
            },
          ],
    ),
  };
  return `${JSON.stringify(manifest, null, 2)}\n`;
}

/** Every file of public/, by file name. The same font and pinned packages give the same bytes. */
export async function renderSiteIcons(
  outliner: GlyphOutliner,
): Promise<ReadonlyMap<string, Uint8Array>> {
  const encoder = new TextEncoder();
  const fullMark = renderMonogramSvg(outliner, ICON_INK_FRACTIONS.full);
  const { sizePixels: faviconSize } = FAVICON_FILE;
  const favicon = encodeIco(
    await encodeNeutralPng(fullMark, { width: faviconSize, height: faviconSize }),
    faviconSize,
  );
  const pngs = await Promise.all(
    PNG_ICON_FILES.map(
      async ({ fileName, sizePixels, inkFraction }): Promise<readonly [string, Uint8Array]> => [
        fileName,
        await encodeNeutralPng(renderMonogramSvg(outliner, inkFraction), {
          width: sizePixels,
          height: sizePixels,
        }),
      ],
    ),
  );
  return new Map<string, Uint8Array>([
    [SVG_ICON_FILE_NAME, encoder.encode(`${fullMark}\n`)],
    [FAVICON_FILE.fileName, favicon],
    ...pngs,
    [WEB_MANIFEST_FILE_NAME, encoder.encode(renderWebManifest())],
  ]);
}
