/**
 * `web-check` step: structural checks over every built page that html-validate does not make.
 * Pure core (auditBuiltSite) plus a thin command. Every failure is reported, not just the first.
 */
import { WEB_ERROR_CODES } from '../src/server/errors.js';
import {
  classifyBuiltPageAgainst,
  PAGE_TYPES,
  type PageTypeDefinition,
} from '../src/server/page-types.js';
import {
  type BuiltSite,
  iterateBuiltPages,
  listBuiltPagePaths,
  readBuiltSite,
  readText,
  toSiteFilePath,
} from './built-site.js';
import { collectModuleClosure, partitionPageModuleUrls } from './island-assets.js';
import { extractPageFacts, ISLAND_MODULE_ATTRIBUTES } from './page-facts.js';
import { runWebScript } from './run-web-script.js';

export const AUDIT_CHECKS = {
  unclassified: WEB_ERROR_CODES.WEB_PAGE_UNCLASSIFIED,
  javaScript: 'javascript-on-static-page',
  brokenLink: 'broken-internal-link',
  missingFragment: 'missing-fragment-target',
  documentStructure: 'document-structure',
  skipLink: 'skip-link',
  reducedMotion: 'reduced-motion-rule',
  serverCodeInClient: 'server-code-in-client-bundle',
  unresolvedModule: 'unresolved-module',
  thirdPartyScript: 'third-party-script',
  thirdPartyAsset: 'third-party-asset',
} as const;

export type AuditCheck = (typeof AUDIT_CHECKS)[keyof typeof AUDIT_CHECKS];

export interface AuditFailure {
  readonly relativePath: string;
  readonly check: AuditCheck;
  readonly detail: string;
}

export const MAIN_CONTENT_ID = 'main-content';
/** Strings that only server-side database code contains; never in a browser chunk. */
export const SERVER_CODE_MARKERS = ['drizzle-orm', 'pg-protocol'] as const;
const CLIENT_SCRIPT_PATTERN = /^_astro\/.+\.m?js$/;
/** The reduced-motion media query, whitespace removed (minified CSS has none). */
const REDUCED_MOTION_QUERY = 'prefers-reduced-motion:reduce';
/** Where every script the site serves lives: Astro's hashed client assets. */
const CLIENT_ASSET_PREFIX = '_astro/';
/** A URL inside an inline script: a scheme, or a protocol-relative //host.tld. */
const URL_IN_INLINE_SCRIPT = /\bhttps?:|(?<![\w:\\])\/\/[a-z0-9-]+(?:\.[a-z0-9-]+)+/i;
/** A reference that leaves the origin: a scheme other than data:, or protocol-relative //host. */
const CROSS_ORIGIN_REFERENCE = /^\s*(?:\/\/|(?!data:)[a-z][a-z0-9+.-]*:)/i;
/** `@import` or `url(` pointing at another origin, in any CSS (inline or a linked stylesheet). */
const CROSS_ORIGIN_CSS_REFERENCE =
  /@import\s+(?:url\(\s*)?["']?\s*(?:\/\/|(?!data:)[a-z][a-z0-9+.-]*:)|url\(\s*["']?\s*(?:\/\/|(?!data:)[a-z][a-z0-9+.-]*:)/i;
/**
 * Link relations that never fetch anything (a canonical URL is absolute by nature). Every other
 * `<link href>` must stay on this origin: fonts and styles are self-hosted (AC 5).
 */
const NON_FETCHING_LINK_RELATIONS: ReadonlySet<string> = new Set(['canonical']);

/** The built file an internal page link resolves to: '/x' → 'x/index.html' or 'x'. */
function resolvesToFile(site: BuiltSite, urlPath: string): boolean {
  const filePath = toSiteFilePath(urlPath);
  if (filePath === undefined) {
    return true;
  }
  const trimmed = filePath.replace(/\/$/, '');
  const candidates =
    trimmed === '' ? ['index.html'] : [trimmed, `${trimmed}/index.html`, `${trimmed}.html`];
  return candidates.some((candidate) => site.files.has(candidate));
}

/**
 * The structural checks for one page against the built site it links into. Exported for pages that
 * exist only on demand (the lookup result states), which the route integration test audits against
 * the fixture build's dist/client.
 */
export function auditPage(
  site: BuiltSite,
  relativePath: string,
  html: string,
  definition: PageTypeDefinition,
): readonly AuditFailure[] {
  const failures: AuditFailure[] = [];
  const fail = (check: AuditCheck, detail: string): void => {
    failures.push({ relativePath, check, detail });
  };
  const page = extractPageFacts(html);

  if (!definition.javaScriptAllowed) {
    if (page.scriptCount > 0) {
      fail(
        AUDIT_CHECKS.javaScript,
        `${page.scriptCount} <script> element(s) on a page type without JavaScript`,
      );
    }
    for (const { elementName, attributeName } of page.inlineHandlers) {
      fail(AUDIT_CHECKS.javaScript, `inline handler ${attributeName} on <${elementName}>`);
    }
  }

  for (const target of page.references) {
    if (target.startsWith('#')) {
      const id = decodeURIComponent(target.slice(1));
      if (id.length > 0 && !page.elementIds.has(id)) {
        fail(AUDIT_CHECKS.missingFragment, `${target} has no element with that id`);
      }
    } else if (!resolvesToFile(site, target)) {
      fail(AUDIT_CHECKS.brokenLink, `${target} resolves to no built file`);
    }
  }

  // Islands (M2-09): every module an island names must exist, and so must everything it imports.
  for (const island of page.islands) {
    for (const attribute of ISLAND_MODULE_ATTRIBUTES) {
      const url = island[attribute];
      if (url !== undefined && !site.files.has(toSiteFilePath(url) ?? '')) {
        fail(
          AUDIT_CHECKS.unresolvedModule,
          `<astro-island ${attribute}="${url}"> resolves to no built file`,
        );
      }
    }
  }
  const { sitePaths } = partitionPageModuleUrls(page.moduleUrls);
  for (const { from, specifier } of collectModuleClosure(site, sitePaths).unresolved) {
    if (from !== '(page)') {
      fail(
        AUDIT_CHECKS.unresolvedModule,
        `${from} imports "${specifier}", which resolves to no built file`,
      );
    }
  }
  if (definition.javaScriptAllowed) {
    for (const url of [...new Set([...page.scriptSources, ...page.moduleUrls])]) {
      const path = toSiteFilePath(url);
      if (path === undefined || !path.startsWith(CLIENT_ASSET_PREFIX)) {
        fail(
          AUDIT_CHECKS.thirdPartyScript,
          `script ${url} is not a same-origin /${CLIENT_ASSET_PREFIX} asset`,
        );
      }
    }
    for (const text of page.inlineScriptTexts) {
      if (URL_IN_INLINE_SCRIPT.test(text)) {
        fail(AUDIT_CHECKS.thirdPartyScript, 'an inline script contains a URL');
      }
    }
  } else if (page.islands.length > 0) {
    fail(AUDIT_CHECKS.javaScript, '<astro-island> on a page type without JavaScript');
  }

  // Self-hosted fonts and styles (M2-09, AC 5): no cross-origin link, @import or url().
  for (const link of page.links) {
    const fetchesNothing =
      link.relations.length > 0 &&
      link.relations.every((relation) => NON_FETCHING_LINK_RELATIONS.has(relation));
    if (CROSS_ORIGIN_REFERENCE.test(link.href) && !fetchesNothing) {
      fail(
        AUDIT_CHECKS.thirdPartyAsset,
        `<link rel="${link.relations.join(' ')}"${link.as === null ? '' : ` as="${link.as}"`}> loads ${link.href} from another origin`,
      );
    }
  }
  if (
    [...page.styleTexts, ...page.styleAttributes].some((css) =>
      CROSS_ORIGIN_CSS_REFERENCE.test(css),
    )
  ) {
    fail(AUDIT_CHECKS.thirdPartyAsset, 'an inline style imports or references another origin');
  }

  if (page.documentLanguage !== 'en') {
    fail(AUDIT_CHECKS.documentStructure, '<html> lacks lang="en"');
  }
  const mains = page.mainElementIds;
  if (mains.length !== 1 || mains[0] !== MAIN_CONTENT_ID) {
    fail(
      AUDIT_CHECKS.documentStructure,
      `expected exactly one <main id="${MAIN_CONTENT_ID}">, found ${mains.length}`,
    );
  }
  if (page.headingLevelOneCount !== 1) {
    fail(
      AUDIT_CHECKS.documentStructure,
      `expected exactly one <h1>, found ${page.headingLevelOneCount}`,
    );
  }

  if (page.firstFocusableHref !== `#${MAIN_CONTENT_ID}`) {
    fail(AUDIT_CHECKS.skipLink, `the first focusable element is not a link to #${MAIN_CONTENT_ID}`);
  }

  const stylesheetPaths = page.stylesheetHrefs
    .map((href) => toSiteFilePath(href))
    .flatMap((path) => (path === undefined ? [] : [path]));
  for (const path of stylesheetPaths) {
    if (CROSS_ORIGIN_CSS_REFERENCE.test(readText(site, path) ?? '')) {
      fail(AUDIT_CHECKS.thirdPartyAsset, `${path} imports or references another origin`);
    }
  }
  const stylesheets = stylesheetPaths.map((path) => readText(site, path) ?? '');
  if (!stylesheets.some((css) => css.replace(/\s+/g, '').includes(REDUCED_MOTION_QUERY))) {
    fail(
      AUDIT_CHECKS.reducedMotion,
      'no linked stylesheet has a prefers-reduced-motion: reduce block',
    );
  }
  return failures;
}

/**
 * Audits every page and client chunk of the site. Pure apart from parsing and the site's lazy
 * reads: pages are read and parsed one at a time, and only their failures are kept.
 */
export function auditBuiltSite<Name extends string>(
  site: BuiltSite,
  pageTypes: Readonly<Record<Name, PageTypeDefinition>>,
): readonly AuditFailure[] {
  const pageFailures: AuditFailure[] = [];
  for (const { relativePath, html } of iterateBuiltPages(site)) {
    const classified = classifyBuiltPageAgainst(relativePath, pageTypes);
    if (classified.kind === 'classified') {
      pageFailures.push(...auditPage(site, relativePath, html, pageTypes[classified.pageType]));
      continue;
    }
    const detail =
      classified.kind === 'ambiguous'
        ? `matches several page types: ${classified.matches.join(', ')}`
        : 'matches no page type';
    pageFailures.push({ relativePath, check: AUDIT_CHECKS.unclassified, detail });
  }
  const chunkFailures = [...site.files.keys()]
    .filter((path) => CLIENT_SCRIPT_PATTERN.test(path))
    .flatMap((path) => {
      const source = readText(site, path) ?? '';
      return SERVER_CODE_MARKERS.filter((marker) => source.includes(marker)).map((marker) => ({
        relativePath: path,
        check: AUDIT_CHECKS.serverCodeInClient,
        detail: `contains "${marker}": a browser chunk imports server code`,
      }));
    });
  return [...pageFailures, ...chunkFailures];
}

/**
 * How many built pages each page type has, in the table's declaration order (zero included), so
 * a build that silently dropped a type's pages shows in the audit output ("legislator: 162 pages").
 * Unclassified and ambiguous pages are counted by the audit's failures, not here.
 */
export function countPagesByType<Name extends string>(
  site: BuiltSite,
  pageTypes: Readonly<Record<Name, PageTypeDefinition>>,
): ReadonlyMap<Name, number> {
  const names = Object.keys(pageTypes) as Name[];
  // Paths only: classification reads no page (M2-16 heap rule).
  const classified = listBuiltPagePaths(site).flatMap((relativePath) => {
    const page = classifyBuiltPageAgainst(relativePath, pageTypes);
    return page.kind === 'classified' ? [page.pageType] : [];
  });
  return new Map(
    names.map((name) => [name, classified.filter((pageType) => pageType === name).length]),
  );
}

/** 'legislator: 162 pages' per type, one per line. */
export function formatPageCounts(counts: ReadonlyMap<string, number>): string {
  return [...counts]
    .map(([name, count]) => `  ${name}: ${count} ${count === 1 ? 'page' : 'pages'}`)
    .join('\n');
}

export function formatAuditFailures(failures: readonly AuditFailure[]): string {
  return failures
    .map((failure) => `  ${failure.relativePath}: [${failure.check}] ${failure.detail}`)
    .join('\n');
}

const isDirectRun = process.argv[1]?.endsWith('audit-dist.ts') === true;
if (isDirectRun) {
  runWebScript(async () => {
    const directory = process.argv[2];
    if (directory === undefined) {
      throw new Error('usage: audit-dist.ts <dist/client directory>');
    }
    const site = await readBuiltSite(directory);
    const pages = listBuiltPagePaths(site).length;
    const failures = auditBuiltSite(site, PAGE_TYPES);
    console.error(formatPageCounts(countPagesByType(site, PAGE_TYPES)));
    if (failures.length > 0) {
      console.error(`audit-dist: ${failures.length} failure(s) over ${pages} page(s):`);
      console.error(formatAuditFailures(failures));
      process.exitCode = 1;
      return;
    }
    console.error(`audit-dist: ${pages} page(s) pass`);
  });
}
