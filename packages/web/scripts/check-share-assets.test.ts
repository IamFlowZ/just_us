/**
 * check-share-assets over a small constructed site: clean, then with one defect per rule (M2-29 T13).
 * The head comes from the page's own functions, and the icons are the committed ones.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { formatDocumentTitle } from '../src/server/document-title.js';
import {
  SHARE_IMAGE_CONTENT_TYPE,
  SHARE_IMAGE_MAX_BYTES,
  shareImagePath,
} from '../src/server/share/share-cards.js';
import { buildShareHead, type PageShare } from '../src/server/share/share-head.js';
import type { BuiltSite } from './built-site.js';
import {
  checkShareAssets,
  formatShareAssetFailures,
  formatShareAssetSummary,
  MAX_PRINTED_SHARE_ASSET_FAILURES,
  readIcoPngSize,
  readPngSize,
  SHARE_ASSET_CHECKS,
} from './check-share-assets.js';

const ORIGIN = 'https://just-us.example';
const PUBLIC_DIRECTORY = fileURLToPath(new URL('../public/', import.meta.url));
const encoder = new TextEncoder();

const ICON_MARKUP = [
  '<link rel="icon" href="/favicon.ico" sizes="32x32">',
  '<link rel="icon" href="/icon.svg" type="image/svg+xml">',
  '<link rel="apple-touch-icon" href="/apple-touch-icon.png">',
  '<link rel="manifest" href="/manifest.webmanifest">',
  '<meta name="theme-color" media="(prefers-color-scheme: light)" content="#ffffff">',
  '<meta name="theme-color" media="(prefers-color-scheme: dark)" content="#0a0a0a">',
].join('\n');

function pageHtml(share: PageShare, pageTitle: string): string {
  const head = buildShareHead({
    share,
    pageTitle,
    description: 'What the page says.',
    siteOrigin: ORIGIN,
  });
  const url = head.canonicalUrl;
  return [
    `<!DOCTYPE html><html lang="en"><head><title>${formatDocumentTitle(pageTitle)}</title>`,
    `<meta name="description" content="${head.description}">`,
    ...(url === null
      ? []
      : [`<link rel="canonical" href="${url}">`, `<meta property="og:url" content="${url}">`]),
    `<meta property="og:type" content="${head.openGraphType}">`,
    `<meta property="og:site_name" content="${head.siteName}">`,
    `<meta property="og:title" content="${head.title}">`,
    `<meta property="og:description" content="${head.description}">`,
    `<meta property="og:image" content="${head.image.url}">`,
    `<meta property="og:image:type" content="${SHARE_IMAGE_CONTENT_TYPE}">`,
    `<meta property="og:image:width" content="${head.image.width}">`,
    `<meta property="og:image:height" content="${head.image.height}">`,
    `<meta property="og:image:alt" content="${head.image.alt}">`,
    `<meta name="twitter:card" content="${head.twitterCard}">`,
    ICON_MARKUP,
    '</head><body><main><h1>x</h1></main></body></html>',
  ].join('\n');
}

/** The first bytes of a PNG of that size: all this check reads. */
function pngHeader(width: number, height: number, totalBytes = 64): Uint8Array {
  const bytes = new Uint8Array(totalBytes);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
  const view = new DataView(bytes.buffer);
  view.setUint32(16, width);
  view.setUint32(20, height);
  return bytes;
}

const HOME = 'index.html';
const NOT_FOUND = '404.html';
const BILL = 'bills/us/119/hr/1/index.html';
const BILL_IMAGE = shareImagePath('bill').slice(1);

type SiteFiles = Readonly<Record<string, Uint8Array | string>>;

function cleanFiles(): Record<string, Uint8Array | string> {
  return {
    ...Object.fromEntries(
      readdirSync(PUBLIC_DIRECTORY).map((name) => [
        name,
        new Uint8Array(readFileSync(`${PUBLIC_DIRECTORY}${name}`)),
      ]),
    ),
    [HOME]: pageHtml({ pageType: 'home', canonicalPath: '/' }, 'What your Indiana legislators did'),
    [NOT_FOUND]: pageHtml({ pageType: 'notFound', canonicalPath: null }, 'Page not found'),
    [BILL]: pageHtml({ pageType: 'bill', canonicalPath: '/bills/us/119/hr/1' }, 'H.R. 1'),
    [shareImagePath('home').slice(1)]: pngHeader(1200, 630),
    [shareImagePath('notFound').slice(1)]: pngHeader(1200, 630),
    [BILL_IMAGE]: pngHeader(1200, 630),
  };
}

function siteOf(files: SiteFiles): BuiltSite {
  return {
    files: new Map(
      Object.entries(files).map(([path, content]) => [
        path,
        typeof content === 'string' ? encoder.encode(content) : content,
      ]),
    ),
  };
}

function failuresOf(changes: SiteFiles, removed: readonly string[] = []) {
  const files = { ...cleanFiles(), ...changes };
  for (const path of removed) {
    delete files[path];
  }
  return checkShareAssets(siteOf(files), ORIGIN).failures.map(
    ({ relativePath, check }) => `${relativePath}: ${check}`,
  );
}

/** The clean page with one edit, which must really change it. */
function edited(path: string, from: string, to: string): SiteFiles {
  const html = String(cleanFiles()[path]);
  expect(html, `${path} contains the text to edit`).toContain(from);
  return { [path]: html.replace(from, to) };
}

describe('checkShareAssets', () => {
  it('passes a clean site and reports what it measured', () => {
    const report = checkShareAssets(siteOf(cleanFiles()), ORIGIN);
    expect(report.failures, formatShareAssetFailures(report.failures)).toEqual([]);
    expect(report.pageCountByType.get('bill')).toBe(1);
    expect(report.pageCountByType.get('vote')).toBe(0);
    expect(report.imageBytesByPath).toEqual(
      new Map([
        ['share/home-v1.png', 64],
        ['share/not-found-v1.png', 64],
        ['share/bill-v1.png', 64],
      ]),
    );
    expect(formatShareAssetSummary(report)).toBe(
      'share assets: 3 pages of 3 types; 3 card images, largest 64 bytes',
    );
  });

  const canonical = `<link rel="canonical" href="${ORIGIN}/bills/us/119/hr/1">`;
  const ogUrl = `<meta property="og:url" content="${ORIGIN}/bills/us/119/hr/1">`;
  const card = '<meta name="twitter:card" content="summary_large_image">';
  const { missingTag, duplicateTag, wrongValue, foreignUrl, badIcon } = SHARE_ASSET_CHECKS;

  it.each([
    ['no canonical link', canonical, '', [missingTag]],
    ['two canonical links', canonical, `${canonical}${canonical}`, [duplicateTag]],
    [
      'a canonical URL with a trailing slash',
      canonical,
      canonical.replace('/1"', '/1/"'),
      [wrongValue],
    ],
    ['og:url with a trailing slash', ogUrl, ogUrl.replace('/1"', '/1/"'), [wrongValue]],
    [
      'og:url on another origin',
      ogUrl,
      ogUrl.replace(ORIGIN, 'https://other.example'),
      [wrongValue, foreignUrl],
    ],
    ['no twitter:card', card, '', [missingTag]],
    ['a repeated tag', card, `${card}${card}`, [duplicateTag]],
    ['a tag under the wrong attribute', card, card.replace('name=', 'property='), [wrongValue]],
    ['the wrong og:type', 'content="article"', 'content="website"', [wrongValue]],
    ["another page type's image", 'bill-v1.png', 'home-v1.png', [wrongValue]],
    [
      'a title that differs from <title>',
      'og:title" content="H.R. 1"',
      'og:title" content="H.R. 2"',
      [wrongValue],
    ],
    [
      'a description that differs from the meta description',
      'og:description" content="What',
      'og:description" content="Who',
      [wrongValue],
    ],
    ['an empty alt text', 'content="just us. A bill. Page: H.R. 1."', 'content=" "', [wrongValue]],
    [
      'no meta description',
      '<meta name="description" content="What the page says.">',
      '',
      [missingTag],
    ],
    [
      'one theme colour missing',
      '<meta name="theme-color" media="(prefers-color-scheme: dark)" content="#0a0a0a">',
      '',
      [missingTag],
    ],
    ['the wrong theme colour', 'content="#0a0a0a"', 'content="#ff0000"', [wrongValue]],
    [
      'an icon link missing',
      '<link rel="icon" href="/icon.svg" type="image/svg+xml">',
      '',
      [badIcon],
    ],
    [
      'a stylesheet from another origin',
      '</head>',
      '<link rel="stylesheet" href="//cdn.example/x.css"></head>',
      [foreignUrl],
    ],
    [
      'an unknown tag naming another site',
      '</head>',
      '<meta name="twitter:image" content="https://cdn.example/x.png"></head>',
      [foreignUrl],
    ],
  ])('a bill page with %s', (_case, from, to, checks) => {
    expect(failuresOf(edited(BILL, from, to))).toEqual(checks.map((check) => `${BILL}: ${check}`));
  });

  it('refuses a canonical link and og:url on the 404 page', () => {
    const urls = `<link rel="canonical" href="${ORIGIN}/404"><meta property="og:url" content="${ORIGIN}/404">`;
    expect(failuresOf(edited(NOT_FOUND, '</head>', `${urls}</head>`))).toEqual([
      `${NOT_FOUND}: ${wrongValue}`,
      `${NOT_FOUND}: ${wrongValue}`,
    ]);
  });

  it('a site built for another origin fails on every page', () => {
    const report = checkShareAssets(siteOf(cleanFiles()), 'https://other.example');
    expect(new Set(report.failures.map((failure) => failure.relativePath))).toEqual(
      new Set([HOME, NOT_FOUND, BILL]),
    );
    expect(new Set(report.failures.map((failure) => failure.check))).toEqual(
      new Set([wrongValue, foreignUrl]),
    );
  });

  it('a card image: absent, not a PNG, the wrong size, too heavy', () => {
    const { missingImage, badImage } = SHARE_ASSET_CHECKS;
    expect(failuresOf({}, [BILL_IMAGE])).toEqual([`${BILL_IMAGE}: ${missingImage}`]);
    for (const image of [
      'not a png',
      pngHeader(1200, 600),
      pngHeader(1200, 630, SHARE_IMAGE_MAX_BYTES + 1),
    ]) {
      expect(failuresOf({ [BILL_IMAGE]: image })).toEqual([`${BILL_IMAGE}: ${badImage}`]);
    }
    expect(failuresOf({ [BILL_IMAGE]: pngHeader(1200, 630, SHARE_IMAGE_MAX_BYTES) })).toEqual([]);
  });

  it.each(['apple-touch-icon.png', 'favicon.ico', 'icon.svg'])(
    '%s absent or of the wrong kind',
    (name) => {
      expect(failuresOf({}, [name])).toEqual([`${name}: ${badIcon}`]);
      expect(failuresOf({ [name]: 'x'.repeat(64) })).toEqual([`${name}: ${badIcon}`]);
    },
  );

  it('the manifest: absent, not JSON, the wrong shape, an icon absent or of another size', () => {
    const manifest = 'manifest.webmanifest';
    const failure = `${manifest}: ${SHARE_ASSET_CHECKS.badManifest}`;
    expect(failuresOf({}, [manifest])).toEqual([failure]);
    expect(failuresOf({ [manifest]: '{' })).toEqual([failure]);
    const text = readFileSync(`${PUBLIC_DIRECTORY}${manifest}`, 'utf8');
    expect(failuresOf({ [manifest]: text.replace('"browser"', '"standalone"') })).toEqual([
      failure,
    ]);
    expect(failuresOf({ [manifest]: text.replace('/icon-192.png', '/icon-193.png') })).toEqual([
      failure,
    ]);
    // The icon list and the manifest both state the size, so each reports the file.
    expect(failuresOf({ 'icon-192.png': pngHeader(191, 192) })).toEqual([
      `icon-192.png: ${badIcon}`,
      failure,
    ]);
  });

  it('prints at most 200 failures and counts the rest', () => {
    const failure = { relativePath: BILL, check: missingTag, detail: 'x' };
    const lines = formatShareAssetFailures(Array.from({ length: 205 }, () => failure)).split('\n');
    expect(lines).toHaveLength(MAX_PRINTED_SHARE_ASSET_FAILURES + 1);
    expect(lines.at(-1)).toBe('  … and 5 more');
  });
});

describe('the image header readers', () => {
  it('reads a view into a larger buffer from its own start', () => {
    const padded = new Uint8Array(80);
    padded.set(pngHeader(3, 4), 16);
    expect(readPngSize(padded.subarray(16))).toEqual({ width: 3, height: 4 });
  });

  it('gives nothing for truncated or mislabelled files', () => {
    expect(readPngSize(pngHeader(1, 1).subarray(0, 23))).toBeUndefined();
    const favicon = new Uint8Array(readFileSync(`${PUBLIC_DIRECTORY}favicon.ico`));
    expect(readIcoPngSize(favicon)).toEqual({ width: 32, height: 32 });
    expect(readIcoPngSize(favicon.subarray(0, 21))).toBeUndefined();
    expect(readIcoPngSize(favicon.subarray(0, favicon.byteLength - 1))).toBeUndefined();
    const saysSixteen = Uint8Array.from(favicon);
    saysSixteen[6] = 16;
    expect(readIcoPngSize(saysSixteen)).toBeUndefined();
  });
});
