/**
 * The card images: recorded bytes, size, weight and what stops a build (M2-29 T5, T6). Reads the font
 * from node_modules; no network, no database.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { readPngSize } from '../../../scripts/check-share-assets.js';
import { WEB_ERROR_CODES } from '../errors.js';
import { PAGE_TYPE_NAMES } from '../page-types.js';
import {
  SHARE_CARDS,
  SHARE_COLOURS,
  SHARE_IMAGE_MAX_BYTES,
  SHARE_IMAGE_REVISION,
  SHARE_IMAGE_SIZE,
} from '../share/share-cards.js';
import { loadBodyFontOutliner, loadGlyphOutliner } from './glyph-outlines.js';
import { renderShareImage } from './render-share-image.js';
import { MAX_SHARE_LINE_WIDTH, renderShareImageSvg } from './share-image-svg.js';

const recorded = z
  .object({
    revision: z.number(),
    siteHost: z.string(),
    sha256ByPageType: z.record(z.enum(PAGE_TYPE_NAMES), z.string()),
  })
  .parse(
    JSON.parse(
      readFileSync(new URL('./fixtures/share-image-hashes.json', import.meta.url), 'utf8'),
    ),
  );
/** The staging box's name before it had a domain: the longest host the site has been served on. */
const EC2_HOST = 'ec2-54-123-123-123.compute-1.amazonaws.com';
/** An EC2 public name 1,043 px wide: just past the card's 1,040 px. */
const WIDE_EC2_HOST = 'ec2-200-200-200-200.sa-east-1.compute.amazonaws.com';

const outliner = loadBodyFontOutliner();
const render = (label: string, siteHost: string = recorded.siteHost) =>
  renderShareImage(outliner, { label, siteHost });

describe('the card images', () => {
  it('were recorded for the current revision', () => {
    expect(recorded.revision).toBe(SHARE_IMAGE_REVISION);
  });

  it.each(PAGE_TYPE_NAMES)(
    '%s: recorded bytes, twice the same, 1200x630, within 40 KiB',
    async (pageType) => {
      const { label } = SHARE_CARDS[pageType];
      const png = await render(label);
      expect(
        createHash('sha256').update(png).digest('hex'),
        'The card changed. If its pixels changed, raise SHARE_IMAGE_REVISION so platforms fetch the new image; then record the new hashes in fixtures/share-image-hashes.json. If only sharp changed, record the hashes.',
      ).toBe(recorded.sha256ByPageType[pageType]);
      expect(Buffer.compare(png, await render(label))).toBe(0);
      expect(readPngSize(png)).toEqual(SHARE_IMAGE_SIZE);
      expect(png.byteLength).toBeLessThanOrEqual(SHARE_IMAGE_MAX_BYTES);
    },
  );

  it('are 8-bit greyscale without a palette, the encoding that is the same on every platform', async () => {
    const png = await render('A bill');
    const [bitDepth, colourType] = [png[24], png[25]];
    expect({ bitDepth, colourType }).toEqual({ bitDepth: 8, colourType: 0 });
  });
});

describe('renderShareImageSvg', () => {
  it('draws outlines only, so no system font can change the picture', () => {
    for (const pageType of PAGE_TYPE_NAMES) {
      const svg = renderShareImageSvg(outliner, {
        label: SHARE_CARDS[pageType].label,
        siteHost: recorded.siteHost,
      });
      expect(svg.match(/<path /g)).toHaveLength(3);
      expect(svg).not.toMatch(/<text|font-family/);
      expect(svg).not.toMatch(/NaN|undefined|Infinity/);
    }
  });

  it('holds an EC2 host name', () => {
    expect(() =>
      renderShareImageSvg(outliner, { label: 'A bill', siteHost: EC2_HOST }),
    ).not.toThrow();
  });

  it('leaves out a host too wide for the card instead of stopping the build', async () => {
    const { widthPixels } = outliner.outline({
      text: WIDE_EC2_HOST,
      fontSizePixels: 40,
      x: 0,
      baselineY: 0,
      fill: '#000000',
    });
    expect(widthPixels).toBeGreaterThan(MAX_SHARE_LINE_WIDTH);
    expect(widthPixels).toBeLessThan(MAX_SHARE_LINE_WIDTH + 10);
    const svg = renderShareImageSvg(outliner, { label: 'A bill', siteHost: WIDE_EC2_HOST });
    expect(svg.match(/<path /g)).toHaveLength(2);
    expect(svg).not.toContain(SHARE_COLOURS.mutedInk);
    const png = await render('A bill', WIDE_EC2_HOST);
    expect(readPngSize(png)).toEqual(SHARE_IMAGE_SIZE);
    expect(Buffer.compare(png, await render('A bill'))).not.toBe(0);
  });

  it.each([
    ['a character the font lacks', { label: 'A 法案', siteHost: 'just-us.fyi' }, 'no glyph'],
    ['a label too wide', { label: 'W'.repeat(40), siteHost: 'just-us.fyi' }, 'px wide'],
    [
      'a host with a character the font lacks',
      { label: 'A bill', siteHost: '漢字.org' },
      'no glyph',
    ],
  ])('stops the build on %s', (_case, content, problem) => {
    expect(() => renderShareImageSvg(outliner, content)).toThrow(
      expect.objectContaining({
        code: WEB_ERROR_CODES.WEB_SHARE_IMAGE_TEXT_INVALID,
        message: expect.stringContaining(problem),
      }),
    );
  });
});

describe('the glyph outliner', () => {
  it('refuses to measure text without ink', () => {
    expect(() => outliner.measure(' ')).toThrow(
      expect.objectContaining({ code: WEB_ERROR_CODES.WEB_SHARE_IMAGE_TEXT_INVALID }),
    );
  });

  it.each([
    ['missing', '@fontsource-variable/no-such-font/files/none.woff2'],
    ['not a font', '@fontsource-variable/atkinson-hyperlegible-next/package.json'],
  ])('names the font file when it is %s', (_case, specifier) => {
    expect(() => loadGlyphOutliner(specifier)).toThrow(
      expect.objectContaining({
        code: WEB_ERROR_CODES.WEB_SHARE_IMAGE_FONT_UNREADABLE,
        message: expect.stringContaining(specifier),
        cause: expect.anything(),
      }),
    );
  });
});
