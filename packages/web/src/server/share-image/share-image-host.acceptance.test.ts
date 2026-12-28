/**
 * M2-29 tester: the site's host is drawn on every card, so long or odd SITE_ORIGIN values must either
 * be refused (WEB_SITE_ORIGIN_INVALID) or stop the build (WEB_SHARE_IMAGE_TEXT_INVALID, design §5),
 * never draw off the card or as tofu. Also: the same input gives the same bytes.
 */
import { describe, expect, it } from 'vitest';
import { ShareImageTextError } from '../errors.js';
import { PAGE_TYPE_NAMES } from '../page-types.js';
import { SHARE_CARDS } from '../share/share-cards.js';
import { resolveSiteConfiguration } from '../site-origin.js';
import { loadBodyFontOutliner } from './glyph-outlines.js';
import { renderShareImage } from './render-share-image.js';
import { renderShareImageSvg } from './share-image-svg.js';

const outliner = loadBodyFontOutliner();

function draw(siteHost: string): string {
  return renderShareImageSvg(outliner, { label: 'A vote', siteHost });
}

/** Every x coordinate drawn, from the absolute M/L/Q/C commands of every path. */
function largestX(svg: string): number {
  const xs = [...svg.matchAll(/[MLQC]([-\d. ]+)/g)].flatMap((match) =>
    (match[1] ?? '')
      .trim()
      .split(/\s+/)
      .filter((_value, index) => index % 2 === 0)
      .map(Number),
  );
  return Math.max(...xs);
}

describe('SITE_ORIGIN hosts (M2-29)', () => {
  it.each([
    'https://just-us.fyi:8443',
    'https://just-us.fyi:443',
    'https://bücher.example',
    'https://127.0.0.1',
    'https://localhost',
  ])('%s never reaches a card: the origin is refused', (origin) => {
    expect(resolveSiteConfiguration(origin).kind).toBe('invalid');
  });

  it('a punycode (IDN) host is accepted and drawn in full', () => {
    expect(resolveSiteConfiguration('https://xn--bcher-kva.example').kind).toBe('configured');
    expect(largestX(draw('xn--bcher-kva.example'))).toBeLessThanOrEqual(1120);
  });

  it('EC2 host names of us-east-2 (deploy/inputs.env) fit on the card, even with wide digits', () => {
    // us-east-2 public addresses start 3, 13, 18 or 52; the other octets are the widest ones.
    for (const address of ['3-255-255-255', '13-200-200-200', '18-200-200-200', '52-255-255-255']) {
      const host = `ec2-${address}.us-east-2.compute.amazonaws.com`;
      expect(largestX(draw(host)), host).toBeLessThanOrEqual(1120);
    }
  });

  it.each([
    `${'a'.repeat(63)}.example`,
    `${'m'.repeat(63)}.org`,
    `${'sub.'.repeat(20)}example.org`,
  ])('%s is a valid origin that stops the build with the typed error', (host) => {
    expect(resolveSiteConfiguration(`https://${host}`).kind).toBe('configured');
    let thrown: unknown;
    try {
      draw(host);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(ShareImageTextError);
    expect((thrown as ShareImageTextError).code).toBe('WEB_SHARE_IMAGE_TEXT_INVALID');
  });

  it('a character the font lacks stops the build instead of drawing tofu', () => {
    expect(() => draw('漢字.example')).toThrow(ShareImageTextError);
  });
});

describe('card bytes are a function of the input (M2-29)', () => {
  it('two renders of all nine cards, with separately loaded fonts, are identical', async () => {
    const renderAll = async (): Promise<readonly string[]> => {
      const freshOutliner = loadBodyFontOutliner();
      const images = await Promise.all(
        PAGE_TYPE_NAMES.map((pageType) =>
          renderShareImage(freshOutliner, {
            label: SHARE_CARDS[pageType].label,
            siteHost: 'just-us.fyi',
          }),
        ),
      );
      return images.map((image) => Buffer.from(image).toString('base64'));
    };
    const first = await renderAll();
    expect(await renderAll()).toEqual(first);
    expect(new Set(first).size).toBe(PAGE_TYPE_NAMES.length);
  });
});
