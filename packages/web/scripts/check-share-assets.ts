/**
 * `web-check` step (M2-29 §3.6): the link-preview tags, card images, icons and web manifest of the
 * built site. Each page's tags must be the ones its page type names, on this build's origin, and must
 * agree with its own title and description. Pure core (checkShareAssets) plus a thin command. Every
 * failure is reported, not just the first, as audit-dist does.
 */
import { z } from 'zod';
import { formatDocumentTitle, SITE_NAME } from '../src/server/document-title.js';
import {
  classifyBuiltPage,
  PAGE_TYPE_NAMES,
  PAGE_TYPES,
  type PageTypeName,
} from '../src/server/page-types.js';
import {
  SHARE_CARDS,
  SHARE_COLOURS,
  SHARE_IMAGE_CONTENT_TYPE,
  SHARE_IMAGE_MAX_BYTES,
  SHARE_IMAGE_SIZE,
  shareImagePath,
} from '../src/server/share/share-cards.js';
import { TWITTER_CARD } from '../src/server/share/share-head.js';
import {
  APPLE_TOUCH_ICON_FILE,
  FAVICON_FILE,
  iconSizeText,
  MANIFEST_ICON_PURPOSES,
  PNG_ICON_FILES,
  SVG_ICON_FILE_NAME,
  WEB_MANIFEST_FILE_NAME,
} from '../src/server/share/site-icon-files.js';
import { describeSiteOriginProblem, resolveSiteConfiguration } from '../src/server/site-origin.js';
import { countPagesByType } from './audit-dist.js';
import {
  type BuiltSite,
  iterateBuiltPages,
  readBuiltSite,
  readText,
  toSiteFilePath,
} from './built-site.js';
import { canonicalPathOfBuiltPage } from './check-sitemap.js';
import { extractPageFacts, type PageFacts, type PageMetaTag } from './page-facts.js';
import { runWebScript } from './run-web-script.js';

export const SHARE_ASSET_CHECKS = {
  missingTag: 'share-tag-missing',
  duplicateTag: 'share-tag-duplicate',
  /** A tag that disagrees with its page: type, URL, title, description, or present on the 404 page. */
  wrongValue: 'share-tag-value',
  /** A `meta` holding an absolute URL, or a `link href`, that leaves this build's origin. */
  foreignUrl: 'share-url-not-on-origin',
  missingImage: 'share-image-missing',
  /** Not a PNG, not 1200×630, or over 40 KiB. */
  badImage: 'share-image-format',
  /** An icon link absent from a page, or an icon file absent, of the wrong kind or the wrong size. */
  badIcon: 'site-icon',
  badManifest: 'web-manifest',
} as const;
export type ShareAssetCheck = (typeof SHARE_ASSET_CHECKS)[keyof typeof SHARE_ASSET_CHECKS];

export interface ShareAssetFailure {
  readonly relativePath: string;
  readonly check: ShareAssetCheck;
  readonly detail: string;
}

export interface ShareAssetReport {
  readonly failures: readonly ShareAssetFailure[];
  readonly pageCountByType: ReadonlyMap<PageTypeName, number>;
  readonly imageBytesByPath: ReadonlyMap<string, number>;
}

/** A whole attribute value that is an absolute or protocol-relative URL. */
const ABSOLUTE_URL = /^\s*(?:[a-z][a-z0-9+.-]*:)?\/\/\S+\s*$/i;
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const;
/** Signature (8), chunk length (4), 'IHDR' (4), width (4), height (4). */
const PNG_BYTES_THROUGH_SIZE = 24;
const PNG_WIDTH_OFFSET = 16;
const PNG_HEIGHT_OFFSET = 20;
const IHDR_CHUNK_TYPE = 0x49484452;
/** ICONDIR (6 bytes) and one ICONDIRENTRY (16 bytes); see encode-ico.ts. */
const ICO_HEADER_BYTES = 22;
const ICO_RESOURCE_TYPE = 1;

const LIGHT_SCHEME = '(prefers-color-scheme: light)';
const DARK_SCHEME = '(prefers-color-scheme: dark)';

/** The icon and manifest links every page carries: relation and href. */
const REQUIRED_ICON_LINKS = [
  ['icon', `/${FAVICON_FILE.fileName}`],
  ['icon', `/${SVG_ICON_FILE_NAME}`],
  ['apple-touch-icon', `/${APPLE_TOUCH_ICON_FILE.fileName}`],
  ['manifest', `/${WEB_MANIFEST_FILE_NAME}`],
] as const;

const webManifestSchema = z.object({
  name: z.literal(SITE_NAME),
  short_name: z.literal(SITE_NAME),
  start_url: z.literal('/'),
  display: z.literal('browser'),
  background_color: z.literal(SHARE_COLOURS.paper),
  theme_color: z.literal(SHARE_COLOURS.paper),
  icons: z
    .array(
      z.object({
        src: z.string().startsWith('/'),
        sizes: z.string().regex(/^\d+x\d+$/),
        type: z.literal(SHARE_IMAGE_CONTENT_TYPE),
        purpose: z.enum(MANIFEST_ICON_PURPOSES),
      }),
    )
    .min(1),
});

interface PixelSize {
  readonly width: number;
  readonly height: number;
}

/** The size a PNG states in its IHDR chunk, or undefined when the bytes are not a PNG. */
export function readPngSize(bytes: Uint8Array): PixelSize | undefined {
  if (
    bytes.byteLength < PNG_BYTES_THROUGH_SIZE ||
    PNG_SIGNATURE.some((expected, index) => bytes[index] !== expected)
  ) {
    return undefined;
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(12) !== IHDR_CHUNK_TYPE) {
    return undefined;
  }
  return { width: view.getUint32(PNG_WIDTH_OFFSET), height: view.getUint32(PNG_HEIGHT_OFFSET) };
}

/** The size of the one PNG inside an ICO file, or undefined when it is not such a file. */
export function readIcoPngSize(bytes: Uint8Array): PixelSize | undefined {
  if (bytes.byteLength < ICO_HEADER_BYTES) {
    return undefined;
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const isOneIcon =
    view.getUint16(0, true) === 0 &&
    view.getUint16(2, true) === ICO_RESOURCE_TYPE &&
    view.getUint16(4, true) === 1;
  const imageBytes = view.getUint32(14, true);
  const imageOffset = view.getUint32(18, true);
  if (!isOneIcon || imageOffset + imageBytes !== bytes.byteLength) {
    return undefined;
  }
  const size = readPngSize(bytes.subarray(imageOffset));
  return size !== undefined && size.width === bytes[6] && size.height === bytes[7]
    ? size
    : undefined;
}

type ReportFailure = (check: ShareAssetCheck, detail: string) => void;

/** One tag a page must carry exactly once. */
interface ExpectedTag {
  readonly attribute: PageMetaTag['attribute'];
  readonly key: string;
  /** The exact content, or undefined when any non-blank text will do (the alt text). */
  readonly content: string | undefined;
}

function expectedTagsOf(
  pageType: PageTypeName,
  canonicalUrl: string | null,
  metaDescription: string | undefined,
  origin: string,
): readonly ExpectedTag[] {
  const property = (key: string, content: string | undefined): ExpectedTag => ({
    attribute: 'property',
    key,
    content,
  });
  return [
    property('og:type', SHARE_CARDS[pageType].openGraphType),
    ...(canonicalUrl === null ? [] : [property('og:url', canonicalUrl)]),
    property('og:site_name', SITE_NAME),
    property('og:title', undefined),
    property('og:description', metaDescription),
    property('og:image', `${origin}${shareImagePath(pageType)}`),
    property('og:image:type', SHARE_IMAGE_CONTENT_TYPE),
    property('og:image:width', String(SHARE_IMAGE_SIZE.width)),
    property('og:image:height', String(SHARE_IMAGE_SIZE.height)),
    property('og:image:alt', undefined),
    { attribute: 'name', key: 'twitter:card', content: TWITTER_CARD },
  ];
}

/** The single value of a tag, after reporting that it is missing, repeated or not what is expected. */
function checkTag(page: PageFacts, expected: ExpectedTag, fail: ReportFailure): string | undefined {
  const { attribute, key, content } = expected;
  const [tag, ...others] = page.metaTags.filter((candidate) => candidate.key === key);
  if (tag === undefined) {
    fail(SHARE_ASSET_CHECKS.missingTag, `no <meta ${attribute}="${key}">`);
    return undefined;
  }
  if (others.length > 0) {
    fail(SHARE_ASSET_CHECKS.duplicateTag, `${others.length + 1} ${key} tags; expected 1`);
  }
  if (tag.attribute !== attribute) {
    fail(SHARE_ASSET_CHECKS.wrongValue, `${key} is in "${tag.attribute}", not "${attribute}"`);
  }
  if (tag.content.trim() === '') {
    fail(SHARE_ASSET_CHECKS.wrongValue, `${key} is empty`);
  } else if (content !== undefined && tag.content !== content) {
    fail(
      SHARE_ASSET_CHECKS.wrongValue,
      `${key} is ${JSON.stringify(tag.content)}; expected ${JSON.stringify(content)}`,
    );
  }
  return tag.content;
}

function checkCanonicalLink(
  page: PageFacts,
  canonicalUrl: string | null,
  fail: ReportFailure,
): void {
  const canonicals = page.links.filter((link) => link.relations.includes('canonical'));
  if (canonicalUrl === null) {
    if (canonicals.length > 0) {
      fail(SHARE_ASSET_CHECKS.wrongValue, 'the 404 page has a canonical link; it has no true URL');
    }
    if (page.metaTags.some((tag) => tag.key === 'og:url')) {
      fail(SHARE_ASSET_CHECKS.wrongValue, 'the 404 page has og:url; it has no true URL');
    }
    return;
  }
  const [canonical, ...others] = canonicals;
  if (canonical === undefined) {
    fail(SHARE_ASSET_CHECKS.missingTag, 'no <link rel="canonical">');
    return;
  }
  if (others.length > 0) {
    fail(SHARE_ASSET_CHECKS.duplicateTag, `${canonicals.length} canonical links; expected 1`);
  }
  if (canonical.href !== canonicalUrl) {
    fail(
      SHARE_ASSET_CHECKS.wrongValue,
      `canonical is ${JSON.stringify(canonical.href)}; expected ${JSON.stringify(canonicalUrl)}`,
    );
  }
}

/** The two theme colours, one per colour scheme. */
function checkThemeColours(page: PageFacts, fail: ReportFailure): void {
  const tags = page.metaTags.filter((tag) => tag.key === 'theme-color');
  for (const [media, colour] of [
    [LIGHT_SCHEME, SHARE_COLOURS.paper],
    [DARK_SCHEME, SHARE_COLOURS.darkPaper],
  ] as const) {
    const [tag, ...others] = tags.filter((candidate) => candidate.media === media);
    if (tag === undefined) {
      fail(SHARE_ASSET_CHECKS.missingTag, `no theme-color for ${media}`);
    } else if (others.length > 0) {
      fail(SHARE_ASSET_CHECKS.duplicateTag, `${others.length + 1} theme-color tags for ${media}`);
    } else if (tag.content !== colour) {
      fail(SHARE_ASSET_CHECKS.wrongValue, `theme-color for ${media} is not ${colour}`);
    }
  }
}

function isOnOrigin(url: string, origin: string): boolean {
  return URL.canParse(url, origin) && new URL(url, origin).origin === origin;
}

function checkPage(
  relativePath: string,
  pageType: PageTypeName,
  page: PageFacts,
  origin: string,
  fail: ReportFailure,
): void {
  const canonicalUrl =
    pageType === 'notFound' ? null : `${origin}${canonicalPathOfBuiltPage(relativePath)}`;
  checkCanonicalLink(page, canonicalUrl, fail);

  const metaDescription = page.metaTags.find(
    (tag) => tag.attribute === 'name' && tag.key === 'description',
  )?.content;
  if (metaDescription === undefined) {
    fail(SHARE_ASSET_CHECKS.missingTag, 'no meta description for og:description to match');
  }
  for (const expected of expectedTagsOf(pageType, canonicalUrl, metaDescription, origin)) {
    const content = checkTag(page, expected, fail);
    if (
      expected.key === 'og:title' &&
      content !== undefined &&
      formatDocumentTitle(content) !== page.documentTitle
    ) {
      fail(
        SHARE_ASSET_CHECKS.wrongValue,
        `og:title ${JSON.stringify(content)} does not match <title> ${JSON.stringify(page.documentTitle)}`,
      );
    }
  }
  checkThemeColours(page, fail);

  for (const { key, content } of page.metaTags) {
    if (ABSOLUTE_URL.test(content) && !isOnOrigin(content.trim(), origin)) {
      fail(SHARE_ASSET_CHECKS.foreignUrl, `${key} is ${content}, not on ${origin}`);
    }
  }
  for (const { href, relations } of page.links) {
    if (!isOnOrigin(href, origin)) {
      fail(
        SHARE_ASSET_CHECKS.foreignUrl,
        `<link rel="${relations.join(' ')}"> is ${href}, not on ${origin}`,
      );
    }
  }
  for (const [relation, href] of REQUIRED_ICON_LINKS) {
    if (!page.links.some((link) => link.href === href && link.relations.includes(relation))) {
      fail(SHARE_ASSET_CHECKS.badIcon, `no <link rel="${relation}" href="${href}">`);
    }
  }
}

const describeSize = (size: PixelSize | undefined): string =>
  size === undefined ? 'not readable' : `${size.width}x${size.height}`;

/** The problem with an image that must be a PNG of one size, or undefined when it is right. */
function findPngProblem(bytes: Uint8Array, expected: PixelSize): string | undefined {
  const size = readPngSize(bytes);
  if (size === undefined) {
    return 'is not a PNG';
  }
  return size.width === expected.width && size.height === expected.height
    ? undefined
    : `is ${describeSize(size)}; expected ${describeSize(expected)}`;
}

/** Measures each card image that some built page names, once. */
function checkCardImages(
  site: BuiltSite,
  pageTypes: readonly PageTypeName[],
  failures: ShareAssetFailure[],
): ReadonlyMap<string, number> {
  const imageBytesByPath = new Map<string, number>();
  for (const relativePath of pageTypes.map((pageType) => shareImagePath(pageType).slice(1))) {
    const fail: ReportFailure = (check, detail) => {
      failures.push({ relativePath, check, detail });
    };
    const bytes = site.files.get(relativePath);
    if (bytes === undefined) {
      fail(SHARE_ASSET_CHECKS.missingImage, 'named by og:image but not built');
      continue;
    }
    imageBytesByPath.set(relativePath, bytes.byteLength);
    const problem = findPngProblem(bytes, SHARE_IMAGE_SIZE);
    if (problem !== undefined) {
      fail(SHARE_ASSET_CHECKS.badImage, problem);
    }
    if (bytes.byteLength > SHARE_IMAGE_MAX_BYTES) {
      fail(
        SHARE_ASSET_CHECKS.badImage,
        `is ${bytes.byteLength} bytes; the limit is ${SHARE_IMAGE_MAX_BYTES}`,
      );
    }
  }
  return imageBytesByPath;
}

function checkIconFiles(site: BuiltSite, failures: ShareAssetFailure[]): void {
  const fail = (relativePath: string, detail: string): void => {
    failures.push({ relativePath, check: SHARE_ASSET_CHECKS.badIcon, detail });
  };
  for (const { fileName, sizePixels } of PNG_ICON_FILES) {
    const bytes = site.files.get(fileName);
    const problem =
      bytes === undefined
        ? 'is not built'
        : findPngProblem(bytes, { width: sizePixels, height: sizePixels });
    if (problem !== undefined) {
      fail(fileName, problem);
    }
  }
  const favicon = site.files.get(FAVICON_FILE.fileName);
  const faviconSize = favicon === undefined ? undefined : readIcoPngSize(favicon);
  if (faviconSize?.width !== FAVICON_FILE.sizePixels) {
    fail(
      FAVICON_FILE.fileName,
      favicon === undefined
        ? 'is not built'
        : `is not an ICO holding one ${iconSizeText(FAVICON_FILE.sizePixels)} PNG (size ${describeSize(faviconSize)})`,
    );
  }
  if (!(readText(site, SVG_ICON_FILE_NAME) ?? '').startsWith('<svg ')) {
    fail(SVG_ICON_FILE_NAME, 'is not built, or is not an SVG');
  }
}

function checkManifest(site: BuiltSite, failures: ShareAssetFailure[]): void {
  const fail = (detail: string): void => {
    failures.push({
      relativePath: WEB_MANIFEST_FILE_NAME,
      check: SHARE_ASSET_CHECKS.badManifest,
      detail,
    });
  };
  const text = readText(site, WEB_MANIFEST_FILE_NAME);
  if (text === undefined) {
    fail('is not built');
    return;
  }
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch (error) {
    fail(`is not JSON: ${error instanceof Error ? error.message : String(error)}`);
    return;
  }
  const parsed = webManifestSchema.safeParse(json);
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      fail(`${issue.path.join('.') || '(root)'}: ${issue.message}`);
    }
    return;
  }
  for (const { src, sizes } of parsed.data.icons) {
    const filePath = toSiteFilePath(src);
    const bytes = filePath === undefined ? undefined : site.files.get(filePath);
    if (bytes === undefined) {
      fail(`${src} is not built`);
      continue;
    }
    const [width = 0, height = 0] = sizes.split('x').map(Number);
    const problem = findPngProblem(bytes, { width, height });
    if (problem !== undefined) {
      fail(`${src} ${problem}`);
    }
  }
}

/**
 * Pure over the built site; reads pages one at a time (M2-16 heap rule). Pages of no or several types
 * are left to audit-dist.
 */
export function checkShareAssets(site: BuiltSite, origin: string): ShareAssetReport {
  const failures: ShareAssetFailure[] = [];
  for (const { relativePath, html } of iterateBuiltPages(site)) {
    const classified = classifyBuiltPage(relativePath);
    if (classified.kind === 'classified') {
      checkPage(
        relativePath,
        classified.pageType,
        extractPageFacts(html),
        origin,
        (check, detail) => failures.push({ relativePath, check, detail }),
      );
    }
  }
  const pageCountByType = countPagesByType(site, PAGE_TYPES);
  const builtPageTypes = PAGE_TYPE_NAMES.filter((name) => (pageCountByType.get(name) ?? 0) > 0);
  const imageBytesByPath = checkCardImages(site, builtPageTypes, failures);
  checkIconFiles(site, failures);
  checkManifest(site, failures);
  return { failures, pageCountByType, imageBytesByPath };
}

/** 'share assets: 6,844 pages of 9 types; 9 card images, largest 15,345 bytes'. */
export function formatShareAssetSummary(report: ShareAssetReport): string {
  const counts = [...report.pageCountByType.values()];
  const pages = counts.reduce((sum, count) => sum + count, 0);
  const types = counts.filter((count) => count > 0).length;
  const largest = Math.max(0, ...report.imageBytesByPath.values());
  return `share assets: ${pages} pages of ${types} types; ${report.imageBytesByPath.size} card images, largest ${largest} bytes`;
}

/** Failure lines printed at most: a layout mistake fails every page. Same cap as check-sitemap. */
export const MAX_PRINTED_SHARE_ASSET_FAILURES = 200;

/** One line per failure, the first `maxLines` of them, then a count of the rest. Pure. */
export function formatShareAssetFailures(
  failures: readonly ShareAssetFailure[],
  maxLines: number = MAX_PRINTED_SHARE_ASSET_FAILURES,
): string {
  const lines = failures
    .slice(0, maxLines)
    .map((failure) => `  ${failure.relativePath}: [${failure.check}] ${failure.detail}`);
  const omitted = failures.length - lines.length;
  return (omitted > 0 ? [...lines, `  … and ${omitted} more`] : lines).join('\n');
}

const isDirectRun = process.argv[1]?.endsWith('check-share-assets.ts') === true;
if (isDirectRun) {
  runWebScript(async () => {
    const directory = process.argv[2];
    if (directory === undefined) {
      throw new Error('usage: check-share-assets.ts <dist/client directory>');
    }
    // The origin the build used: SITE_ORIGIN, or example.invalid when it is unset.
    const resolution = resolveSiteConfiguration(process.env['SITE_ORIGIN']);
    if (resolution.kind === 'invalid') {
      throw new Error(describeSiteOriginProblem(resolution.value, resolution.problem));
    }
    const report = checkShareAssets(await readBuiltSite(directory), resolution.configuration.site);
    console.error(formatShareAssetSummary(report));
    if (report.failures.length > 0) {
      console.error(`check-share-assets: ${report.failures.length} failure(s):`);
      console.error(formatShareAssetFailures(report.failures));
      process.exitCode = 1;
      return;
    }
    console.error('check-share-assets: pass');
  });
}
