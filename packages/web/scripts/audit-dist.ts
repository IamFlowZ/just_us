/**
 * `web-check` step: structural checks over every built page that html-validate does not make.
 * Pure core (auditBuiltSite) plus a thin command. Every failure is reported, not just the first.
 */
import { JSDOM } from 'jsdom';
import { WEB_ERROR_CODES } from '../src/server/errors.js';
import {
  classifyBuiltPageAgainst,
  PAGE_TYPES,
  type PageTypeDefinition,
} from '../src/server/page-types.js';
import {
  type BuiltSite,
  listBuiltPages,
  readBuiltSite,
  readText,
  toSiteFilePath,
} from './built-site.js';
import {
  collectModuleClosure,
  ISLAND_MODULE_ATTRIBUTES,
  listPageModuleUrls,
  partitionPageModuleUrls,
} from './island-assets.js';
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
/** Where every script the site serves lives: Astro's hashed client assets. */
const CLIENT_ASSET_PREFIX = '_astro/';
/** A URL inside an inline script: a scheme, or a protocol-relative //host.tld. */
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
const URL_IN_INLINE_SCRIPT = /\bhttps?:|(?<![\w:\\])\/\/[a-z0-9-]+(?:\.[a-z0-9-]+)+/i;
/** The reduced-motion media query, whitespace removed (minified CSS has none). */
const REDUCED_MOTION_QUERY = 'prefers-reduced-motion:reduce';
const FOCUSABLE_SELECTOR =
  'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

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
  const dom = new JSDOM(html);
  try {
    const document = dom.window.document;

    if (!definition.javaScriptAllowed) {
      const scripts = document.querySelectorAll('script').length;
      if (scripts > 0) {
        fail(
          AUDIT_CHECKS.javaScript,
          `${scripts} <script> element(s) on a page type without JavaScript`,
        );
      }
      for (const element of document.querySelectorAll('*')) {
        for (const attribute of element.getAttributeNames()) {
          if (attribute.toLowerCase().startsWith('on')) {
            fail(AUDIT_CHECKS.javaScript, `inline handler ${attribute} on <${element.localName}>`);
          }
        }
      }
    }

    for (const element of document.querySelectorAll('[href], [src]')) {
      const target = element.getAttribute('href') ?? element.getAttribute('src') ?? '';
      if (target.startsWith('#')) {
        const id = decodeURIComponent(target.slice(1));
        if (id.length > 0 && document.getElementById(id) === null) {
          fail(AUDIT_CHECKS.missingFragment, `${target} has no element with that id`);
        }
      } else if (!resolvesToFile(site, target)) {
        fail(AUDIT_CHECKS.brokenLink, `${target} resolves to no built file`);
      }
    }

    const moduleUrls = listPageModuleUrls(document);
    const { sitePaths } = partitionPageModuleUrls(moduleUrls);
    for (const island of document.querySelectorAll('astro-island')) {
      for (const attribute of ISLAND_MODULE_ATTRIBUTES) {
        const url = island.getAttribute(attribute);
        if (url !== null && url !== '' && !site.files.has(toSiteFilePath(url) ?? '')) {
          fail(
            AUDIT_CHECKS.unresolvedModule,
            `<astro-island ${attribute}="${url}"> resolves to no built file`,
          );
        }
      }
    }
    for (const { from, specifier } of collectModuleClosure(site, sitePaths).unresolved) {
      if (from !== '(page)') {
        fail(
          AUDIT_CHECKS.unresolvedModule,
          `${from} imports "${specifier}", which resolves to no built file`,
        );
      }
    }
    if (definition.javaScriptAllowed) {
      const scriptSources = [...document.querySelectorAll('script[src]')].map(
        (script) => script.getAttribute('src') ?? '',
      );
      for (const url of [...new Set([...scriptSources, ...moduleUrls])]) {
        const path = toSiteFilePath(url);
        if (path === undefined || !path.startsWith(CLIENT_ASSET_PREFIX)) {
          fail(
            AUDIT_CHECKS.thirdPartyScript,
            `script ${url} is not a same-origin /${CLIENT_ASSET_PREFIX} asset`,
          );
        }
      }
      for (const script of document.querySelectorAll('script:not([src])')) {
        if (URL_IN_INLINE_SCRIPT.test(script.textContent ?? '')) {
          fail(AUDIT_CHECKS.thirdPartyScript, 'an inline script contains a URL');
        }
      }
    } else if (document.querySelectorAll('astro-island').length > 0) {
      fail(AUDIT_CHECKS.javaScript, '<astro-island> on a page type without JavaScript');
    }

    if (document.documentElement.getAttribute('lang') !== 'en') {
      fail(AUDIT_CHECKS.documentStructure, '<html> lacks lang="en"');
    }
    const mains = document.querySelectorAll('main');
    if (mains.length !== 1 || mains[0]?.id !== MAIN_CONTENT_ID) {
      fail(
        AUDIT_CHECKS.documentStructure,
        `expected exactly one <main id="${MAIN_CONTENT_ID}">, found ${mains.length}`,
      );
    }
    const headings = document.querySelectorAll('h1').length;
    if (headings !== 1) {
      fail(AUDIT_CHECKS.documentStructure, `expected exactly one <h1>, found ${headings}`);
    }

    const firstFocusable = document.querySelector(FOCUSABLE_SELECTOR);
    if (firstFocusable?.getAttribute('href') !== `#${MAIN_CONTENT_ID}`) {
      fail(
        AUDIT_CHECKS.skipLink,
        `the first focusable element is not a link to #${MAIN_CONTENT_ID}`,
      );
    }

    for (const link of document.querySelectorAll('link[href]')) {
      const href = link.getAttribute('href') ?? '';
      const relations = (link.getAttribute('rel') ?? '').toLowerCase().split(/\s+/).filter(Boolean);
      const fetchesNothing =
        relations.length > 0 &&
        relations.every((relation) => NON_FETCHING_LINK_RELATIONS.has(relation));
      if (CROSS_ORIGIN_REFERENCE.test(href) && !fetchesNothing) {
        const as = link.getAttribute('as');
        fail(
          AUDIT_CHECKS.thirdPartyAsset,
          `<link rel="${relations.join(' ')}"${as === null ? '' : ` as="${as}"`}> loads ${href} from another origin`,
        );
      }
    }
    const inlineStyles = [
      ...[...document.querySelectorAll('style')].map((style) => style.textContent ?? ''),
      ...[...document.querySelectorAll('[style]')].map(
        (element) => element.getAttribute('style') ?? '',
      ),
    ];
    if (inlineStyles.some((css) => CROSS_ORIGIN_CSS_REFERENCE.test(css))) {
      fail(AUDIT_CHECKS.thirdPartyAsset, 'an inline style imports or references another origin');
    }

    const stylesheetPaths = [...document.querySelectorAll('link[rel~="stylesheet"][href]')]
      .map((link) => toSiteFilePath(link.getAttribute('href') ?? ''))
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
  } finally {
    dom.window.close();
  }
  return failures;
}

/** Audits every page and client chunk of the site. Pure apart from parsing. */
export function auditBuiltSite<Name extends string>(
  site: BuiltSite,
  pageTypes: Readonly<Record<Name, PageTypeDefinition>>,
): readonly AuditFailure[] {
  const pageFailures = listBuiltPages(site).flatMap(({ relativePath, html }) => {
    const classified = classifyBuiltPageAgainst(relativePath, pageTypes);
    if (classified.kind === 'classified') {
      return auditPage(site, relativePath, html, pageTypes[classified.pageType]);
    }
    const detail =
      classified.kind === 'ambiguous'
        ? `matches several page types: ${classified.matches.join(', ')}`
        : 'matches no page type';
    return [{ relativePath, check: AUDIT_CHECKS.unclassified, detail }];
  });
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
    const pages = listBuiltPages(site).length;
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
