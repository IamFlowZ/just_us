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
import { extractPageFacts } from './page-facts.js';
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

function auditPage(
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

  const stylesheets = page.stylesheetHrefs
    .map((href) => toSiteFilePath(href))
    .flatMap((path) => (path === undefined ? [] : [readText(site, path) ?? '']));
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
    if (failures.length > 0) {
      console.error(`audit-dist: ${failures.length} failure(s) over ${pages} page(s):`);
      console.error(formatAuditFailures(failures));
      process.exitCode = 1;
      return;
    }
    console.error(`audit-dist: ${pages} page(s) pass`);
  });
}
