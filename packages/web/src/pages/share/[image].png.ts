/**
 * /share/<type>-v<revision>.png (M2-29): one card image per page type, drawn in the build and
 * prerendered, so the web server never loads the renderer. The host in the image is this build's.
 */
import type { APIRoute, GetStaticPaths } from 'astro';
import { siteOriginOf } from '@/server/astro-site-origin';
import { withErrorCodeAsync } from '@/server/error-code-in-message';
import { PAGE_TYPE_NAMES } from '@/server/page-types';
import { SHARE_CARDS, SHARE_IMAGE_CONTENT_TYPE, shareImageName } from '@/server/share/share-cards';
import { type GlyphOutliner, loadBodyFontOutliner } from '@/server/share-image/glyph-outlines';
import { renderShareImage } from '@/server/share-image/render-share-image';

/** The font is parsed once per build, on the first image. */
let bodyFontOutliner: GlyphOutliner | undefined;

export const getStaticPaths = (() =>
  PAGE_TYPE_NAMES.map((pageType) => ({
    params: { image: shareImageName(pageType) },
  }))) satisfies GetStaticPaths;

export const GET: APIRoute = (context) =>
  withErrorCodeAsync(async () => {
    const image = context.params['image'];
    const pageType = PAGE_TYPE_NAMES.find((candidate) => shareImageName(candidate) === image);
    if (pageType === undefined) {
      throw new Error(`impossible: unknown share image ${JSON.stringify(image)}`);
    }
    bodyFontOutliner ??= loadBodyFontOutliner();
    const png = await renderShareImage(bodyFontOutliner, {
      label: SHARE_CARDS[pageType].label,
      siteHost: new URL(siteOriginOf(context)).host,
    });
    return new Response(png, { headers: { 'Content-Type': SHARE_IMAGE_CONTENT_TYPE } });
  });
