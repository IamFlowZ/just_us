/**
 * `web-check` step (M2-15 §3.5): the sitemap and robots.txt against the built site. Parses the
 * sitemap index and every group file it lists as XML (jsdom), checks the protocol's shape and limits,
 * and compares the listed URL set with the built HTML pages in both directions, each page in the
 * sitemap group its page type names. Pure core (checkSitemap) plus a thin command. Every failure is
 * reported, not just the first, as audit-dist does.
 */
import { JSDOM } from 'jsdom';
import { LOOKUP_RESULTS_PATH } from '../src/server/lookup/lookup-paths.js';
import {
  classifyBuiltPageAgainst,
  PAGE_TYPES,
  type PageTypeDefinition,
} from '../src/server/page-types.js';
import { describeSiteOriginProblem, resolveSiteConfiguration } from '../src/server/site-origin.js';
import {
  isSitemapGroup,
  ROBOTS_TXT_PATH,
  SITEMAP_GROUP_OF_PAGE_TYPE,
  SITEMAP_GROUPS,
  SITEMAP_INDEX_PATH,
  type SitemapGroup,
} from '../src/server/sitemap/sitemap-groups.js';
import {
  MAX_SITEMAP_BYTES,
  MAX_URLS_PER_SITEMAP,
  SITEMAP_NAMESPACE,
} from '../src/server/sitemap/sitemap-xml.js';
import { type BuiltSite, listBuiltPagePaths, readBuiltSite, readText } from './built-site.js';
import { runWebScript } from './run-web-script.js';

export const SITEMAP_CHECKS = {
  /** sitemap.xml, a listed group file, or robots.txt absent. */
  missingFile: 'sitemap-file-missing',
  /** The XML parser rejects the file, or it declares a DOCTYPE. */
  notWellFormed: 'sitemap-not-well-formed',
  /** Wrong root or namespace, unknown element, loc count ≠ 1, empty set, over a limit, bad lastmod. */
  shape: 'sitemap-shape',
  /** A loc not `${origin}/…`, or with a query, fragment or trailing slash. */
  foreignUrl: 'sitemap-url-not-on-origin',
  duplicate: 'sitemap-url-duplicate',
  /** Listed, but no built HTML page has that URL. */
  notBuilt: 'sitemap-url-not-built',
  /** A built HTML page of a listed type that no sitemap lists. */
  notListed: 'built-page-not-in-sitemap',
  /** The page type's sitemap group differs from the file the URL is in. */
  wrongGroup: 'sitemap-url-in-wrong-group',
  /** A page whose type maps to null (404) is listed. */
  excludedListed: 'sitemap-lists-excluded-page',
  /** robots.txt lacks the Sitemap line for `${origin}/sitemap.xml` or Disallow: /lookup/results. */
  robots: 'robots-txt',
} as const;
export type SitemapCheck = (typeof SITEMAP_CHECKS)[keyof typeof SITEMAP_CHECKS];

export interface SitemapFailure {
  /** The file the failure is about, relative to dist/client ('sitemap-bills.xml', 'robots.txt'). */
  readonly file: string;
  readonly check: SitemapCheck;
  readonly detail: string;
}

export interface SitemapReport {
  readonly failures: readonly SitemapFailure[];
  /** URLs over all group files (each counted once). */
  readonly listedUrlCount: number;
  /** Built HTML pages whose type maps to a group (every page except 404 today). */
  readonly listablePageCount: number;
  /** URLs per group file that was read, in SITEMAP_GROUPS order. */
  readonly urlCountByGroup: ReadonlyMap<SitemapGroup, number>;
}

const INDEX_FILE = SITEMAP_INDEX_PATH.slice(1);
const ROBOTS_FILE = ROBOTS_TXT_PATH.slice(1);
const INDEX_HTML = 'index.html';
const NESTED_INDEX_HTML = '/index.html';
const HTML_EXTENSION = '.html';
/** The protocol's W3C Datetime: YYYY, YYYY-MM, YYYY-MM-DD, or a date and time with a zone. */
const W3C_DATETIME =
  /^\d{4}(?:-(?:0[1-9]|1[0-2])(?:-(?:0[1-9]|[12]\d|3[01])(?:T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d))?)?)?$/;
const GROUP_FILE_PATTERN = /^\/sitemap-([a-z]+)\.xml$/;

/** 'index.html' → '/', 'legislators/index.html' → '/legislators', '404.html' → '/404'. */
export function canonicalPathOfBuiltPage(relativePath: string): `/${string}` {
  if (relativePath === INDEX_HTML) {
    return '/';
  }
  if (relativePath.endsWith(NESTED_INDEX_HTML)) {
    return `/${relativePath.slice(0, -NESTED_INDEX_HTML.length)}`;
  }
  if (relativePath.endsWith(HTML_EXTENSION)) {
    return `/${relativePath.slice(0, -HTML_EXTENSION.length)}`;
  }
  throw new Error(`impossible: ${relativePath} is not an HTML page`);
}

/** One sitemap entry as read: its loc text (lastmod is checked, not kept). */
interface SitemapEntry {
  readonly location: string;
}

type ParsedSitemap =
  | { readonly kind: 'parsed'; readonly entries: readonly SitemapEntry[] }
  | { readonly kind: 'unusable' };

/**
 * Parses one sitemap document and checks its shape: root element `rootName` in the sitemap
 * namespace, only `entryName` children, each with exactly one loc and at most one valid lastmod.
 * Pushes failures; returns the entries when the document could be read at all.
 */
function parseSitemapDocument(
  file: string,
  text: string,
  rootName: 'urlset' | 'sitemapindex',
  entryName: 'url' | 'sitemap',
  failures: SitemapFailure[],
): ParsedSitemap {
  const fail = (check: SitemapCheck, detail: string): void => {
    failures.push({ file, check, detail });
  };
  if (Buffer.byteLength(text, 'utf8') > MAX_SITEMAP_BYTES) {
    fail(SITEMAP_CHECKS.shape, `larger than the protocol's ${MAX_SITEMAP_BYTES} bytes`);
  }
  let document: Document;
  try {
    document = new JSDOM(text, { contentType: 'application/xml' }).window.document;
  } catch (error) {
    fail(
      SITEMAP_CHECKS.notWellFormed,
      `the XML parser rejects it: ${error instanceof Error ? error.message : String(error)}`,
    );
    return { kind: 'unusable' };
  }
  if (document.doctype !== null) {
    fail(SITEMAP_CHECKS.notWellFormed, 'declares a DOCTYPE; a sitemap has none');
    return { kind: 'unusable' };
  }
  const root = document.documentElement;
  if (root.localName !== rootName || root.namespaceURI !== SITEMAP_NAMESPACE) {
    fail(
      SITEMAP_CHECKS.shape,
      `root is <${root.localName}> in ${JSON.stringify(root.namespaceURI)}; expected <${rootName}> in ${SITEMAP_NAMESPACE}`,
    );
    return { kind: 'unusable' };
  }
  const entries: SitemapEntry[] = [];
  for (const child of root.children) {
    if (child.localName !== entryName || child.namespaceURI !== SITEMAP_NAMESPACE) {
      fail(SITEMAP_CHECKS.shape, `unknown element <${child.tagName}> in <${rootName}>`);
      continue;
    }
    const locations = [...child.children].filter(
      (element) => element.localName === 'loc' && element.namespaceURI === SITEMAP_NAMESPACE,
    );
    const lastModifieds = [...child.children].filter(
      (element) => element.localName === 'lastmod' && element.namespaceURI === SITEMAP_NAMESPACE,
    );
    const unknown = [...child.children].filter(
      (element) => !locations.includes(element) && !lastModifieds.includes(element),
    );
    for (const element of unknown) {
      fail(SITEMAP_CHECKS.shape, `unknown element <${element.tagName}> in <${entryName}>`);
    }
    if (lastModifieds.length > 1) {
      fail(SITEMAP_CHECKS.shape, `<${entryName}> has ${lastModifieds.length} <lastmod> elements`);
    }
    for (const lastModified of lastModifieds) {
      const value = lastModified.textContent ?? '';
      if (!W3C_DATETIME.test(value)) {
        fail(SITEMAP_CHECKS.shape, `lastmod ${JSON.stringify(value)} is not a W3C datetime`);
      }
    }
    const [location, ...extraLocations] = locations;
    if (location === undefined || extraLocations.length > 0) {
      fail(
        SITEMAP_CHECKS.shape,
        `<${entryName}> has ${locations.length} <loc> elements; expected 1`,
      );
      continue;
    }
    entries.push({ location: location.textContent ?? '' });
  }
  if (entries.length === 0) {
    fail(SITEMAP_CHECKS.shape, `<${rootName}> lists nothing`);
  }
  if (entries.length > MAX_URLS_PER_SITEMAP) {
    fail(
      SITEMAP_CHECKS.shape,
      `${entries.length} entries exceed the protocol's ${MAX_URLS_PER_SITEMAP}`,
    );
  }
  return { kind: 'parsed', entries };
}

/**
 * The site path of a loc on `origin` ('/legislators/todd-young'), or undefined after pushing a
 * foreignUrl failure: another origin, a query, a fragment, or a trailing slash (except the root).
 */
function sitePathOf(
  file: string,
  location: string,
  origin: string,
  failures: SitemapFailure[],
): `/${string}` | undefined {
  const fail = (problem: string): undefined => {
    failures.push({
      file,
      check: SITEMAP_CHECKS.foreignUrl,
      detail: `${JSON.stringify(location)} ${problem}`,
    });
    return undefined;
  };
  const originPrefix = `${origin}/`;
  if (!location.startsWith(originPrefix)) {
    return fail(`is not on ${origin}`);
  }
  if (location.includes('?')) {
    return fail('has a query');
  }
  if (location.includes('#')) {
    return fail('has a fragment');
  }
  const path: `/${string}` = `/${location.slice(originPrefix.length)}`;
  if (path !== '/' && path.endsWith('/')) {
    return fail('ends with a slash; the canonical URL has none');
  }
  return path;
}

/** Robots rules: the Sitemap line on this origin and the lookup results Disallow line. */
function checkRobots(site: BuiltSite, origin: string, failures: SitemapFailure[]): void {
  const text = readText(site, ROBOTS_FILE);
  if (text === undefined) {
    failures.push({ file: ROBOTS_FILE, check: SITEMAP_CHECKS.missingFile, detail: 'not built' });
    return;
  }
  const lines = new Set(text.split(/\r?\n/).map((line) => line.trim()));
  const sitemapLine = `Sitemap: ${origin}${SITEMAP_INDEX_PATH}`;
  const disallowLine = `Disallow: ${LOOKUP_RESULTS_PATH}`;
  for (const required of [sitemapLine, disallowLine]) {
    if (!lines.has(required)) {
      failures.push({
        file: ROBOTS_FILE,
        check: SITEMAP_CHECKS.robots,
        detail: `has no line ${JSON.stringify(required)}`,
      });
    }
  }
}

interface ListedUrl {
  readonly file: string;
  readonly group: SitemapGroup;
}

/** Reads the index and each group file it names; returns every listed path with its file. */
function readListedUrls(
  site: BuiltSite,
  origin: string,
  failures: SitemapFailure[],
):
  | {
      readonly listed: ReadonlyMap<string, ListedUrl>;
      readonly urlCountByGroup: ReadonlyMap<SitemapGroup, number>;
    }
  | undefined {
  const indexText = readText(site, INDEX_FILE);
  if (indexText === undefined) {
    failures.push({ file: INDEX_FILE, check: SITEMAP_CHECKS.missingFile, detail: 'not built' });
    return undefined;
  }
  const index = parseSitemapDocument(INDEX_FILE, indexText, 'sitemapindex', 'sitemap', failures);
  if (index.kind === 'unusable') {
    return undefined;
  }
  const groupsInIndex: SitemapGroup[] = [];
  for (const { location } of index.entries) {
    const path = sitePathOf(INDEX_FILE, location, origin, failures);
    if (path === undefined) {
      continue;
    }
    const group = GROUP_FILE_PATTERN.exec(path)?.[1];
    if (group === undefined || !isSitemapGroup(group)) {
      failures.push({
        file: INDEX_FILE,
        check: SITEMAP_CHECKS.shape,
        detail: `${JSON.stringify(location)} is not a sitemap group file (${SITEMAP_GROUPS.join(', ')})`,
      });
      continue;
    }
    if (groupsInIndex.includes(group)) {
      failures.push({
        file: INDEX_FILE,
        check: SITEMAP_CHECKS.duplicate,
        detail: `${JSON.stringify(location)} is listed twice`,
      });
      continue;
    }
    groupsInIndex.push(group);
  }
  const listed = new Map<string, ListedUrl>();
  const urlCountByGroup = new Map<SitemapGroup, number>();
  for (const group of SITEMAP_GROUPS.filter((candidate) => groupsInIndex.includes(candidate))) {
    const file = `sitemap-${group}.xml`;
    const text = readText(site, file);
    if (text === undefined) {
      failures.push({
        file,
        check: SITEMAP_CHECKS.missingFile,
        detail: `listed by ${INDEX_FILE} but not built`,
      });
      continue;
    }
    const parsed = parseSitemapDocument(file, text, 'urlset', 'url', failures);
    if (parsed.kind === 'unusable') {
      continue;
    }
    urlCountByGroup.set(group, parsed.entries.length);
    for (const { location } of parsed.entries) {
      const path = sitePathOf(file, location, origin, failures);
      if (path === undefined) {
        continue;
      }
      const earlier = listed.get(path);
      if (earlier !== undefined) {
        failures.push({
          file,
          check: SITEMAP_CHECKS.duplicate,
          detail: `${JSON.stringify(location)} is also listed in ${earlier.file}`,
        });
        continue;
      }
      listed.set(path, { file, group });
    }
  }
  return { listed, urlCountByGroup };
}

/** A built page by canonical path: its page type's sitemap group (null = excluded). */
interface BuiltPageEntry {
  readonly pageType: string;
  readonly group: SitemapGroup | null;
}

/**
 * Pure over the built site: reads only sitemap*.xml and robots.txt, and lists, never reads, the HTML
 * pages (M2-16 heap rule). Unclassified pages are left to audit-dist.
 */
export function checkSitemap<Name extends string>(
  site: BuiltSite,
  origin: string,
  pageTypes: Readonly<Record<Name, PageTypeDefinition>>,
  groupOfPageType: Readonly<Record<Name, SitemapGroup | null>>,
): SitemapReport {
  const failures: SitemapFailure[] = [];
  checkRobots(site, origin, failures);
  const builtPages = new Map<string, BuiltPageEntry>();
  for (const relativePath of listBuiltPagePaths(site)) {
    const classified = classifyBuiltPageAgainst(relativePath, pageTypes);
    if (classified.kind === 'classified') {
      builtPages.set(canonicalPathOfBuiltPage(relativePath), {
        pageType: classified.pageType,
        group: groupOfPageType[classified.pageType],
      });
    }
  }
  const listablePageCount = [...builtPages.values()].filter((page) => page.group !== null).length;
  const read = readListedUrls(site, origin, failures);
  if (read === undefined) {
    // Without a readable index the comparison would only repeat its failure once per page.
    return { failures, listedUrlCount: 0, listablePageCount, urlCountByGroup: new Map() };
  }
  for (const [path, { file, group }] of read.listed) {
    const page = builtPages.get(path);
    if (page === undefined) {
      failures.push({
        file,
        check: SITEMAP_CHECKS.notBuilt,
        detail: `${path} has no built page`,
      });
    } else if (page.group === null) {
      failures.push({
        file,
        check: SITEMAP_CHECKS.excludedListed,
        detail: `${path} is a ${page.pageType} page, which stays out of the sitemap`,
      });
    } else if (page.group !== group) {
      failures.push({
        file,
        check: SITEMAP_CHECKS.wrongGroup,
        detail: `${path} is a ${page.pageType} page, listed in sitemap-${page.group}.xml`,
      });
    }
  }
  for (const [path, page] of builtPages) {
    if (page.group !== null && !read.listed.has(path)) {
      failures.push({
        file: `sitemap-${page.group}.xml`,
        check: SITEMAP_CHECKS.notListed,
        detail: `${path} (${page.pageType}) is built but not listed`,
      });
    }
  }
  return {
    failures,
    listedUrlCount: read.listed.size,
    listablePageCount,
    urlCountByGroup: read.urlCountByGroup,
  };
}

/** 'sitemap: pages 3, legislators 198, bills 3928, votes 2280 URLs; 6409 URLs for 6409 listable pages'. */
export function formatSitemapSummary(report: SitemapReport): string {
  const groups = [...report.urlCountByGroup]
    .map(([group, count]) => `${group} ${count}`)
    .join(', ');
  return `sitemap: ${groups === '' ? 'no group files' : `${groups} URLs`}; ${report.listedUrlCount} URLs for ${report.listablePageCount} listable pages`;
}

/**
 * Failure lines printed at most: an origin mismatch fails every URL twice (about 12,800 lines), and
 * the first lines say what went wrong. Same cap as validate-html's batch reports.
 */
export const MAX_PRINTED_SITEMAP_FAILURES = 200;

/** One line per failure, the first `maxLines` of them, then a count of the rest. Pure. */
export function formatSitemapFailures(
  failures: readonly SitemapFailure[],
  maxLines: number = MAX_PRINTED_SITEMAP_FAILURES,
): string {
  const lines = failures
    .slice(0, maxLines)
    .map((failure) => `  ${failure.file}: [${failure.check}] ${failure.detail}`);
  const omitted = failures.length - lines.length;
  return (omitted > 0 ? [...lines, `  … and ${omitted} more`] : lines).join('\n');
}

const isDirectRun = process.argv[1]?.endsWith('check-sitemap.ts') === true;
if (isDirectRun) {
  runWebScript(async () => {
    const directory = process.argv[2];
    if (directory === undefined) {
      throw new Error('usage: check-sitemap.ts <dist/client directory>');
    }
    // The origin the build used: SITE_ORIGIN, or example.invalid when it is unset.
    const resolution = resolveSiteConfiguration(process.env['SITE_ORIGIN']);
    if (resolution.kind === 'invalid') {
      throw new Error(describeSiteOriginProblem(resolution.value, resolution.problem));
    }
    const report = checkSitemap(
      await readBuiltSite(directory),
      resolution.configuration.site,
      PAGE_TYPES,
      SITEMAP_GROUP_OF_PAGE_TYPE,
    );
    console.error(formatSitemapSummary(report));
    if (report.failures.length > 0) {
      console.error(`check-sitemap: ${report.failures.length} failure(s):`);
      console.error(formatSitemapFailures(report.failures));
      process.exitCode = 1;
      return;
    }
    console.error('check-sitemap: pass');
  });
}
