/**
 * The JavaScript a built page makes the browser load: module scripts and Astro islands, followed
 * through their imports. Astro loads an island through `<astro-island component-url renderer-url
 * before-hydration-url>` and an inline bootstrap script, so reading `<script src>` alone misses the
 * island's component and its framework runtime (M2-04 review, 2026-12-08). Pure over parsed input.
 */
import { type BuiltSite, readText, toSiteFilePath } from './built-site.js';

/** The `<astro-island>` attributes that name a module the browser imports. */
export const ISLAND_MODULE_ATTRIBUTES = [
  'component-url',
  'renderer-url',
  'before-hydration-url',
] as const;

/**
 * Static imports and re-exports, minified or not: `import{a as b}from"./x.js"`, `import x from './x.js'`,
 * `import"./x.js"`, `import*as x from"./x.js"`, `export{a}from"./x.js"`, `export*from"./x.js"`.
 */
const STATIC_IMPORT =
  /\b(?:import|export)\s*(?:[\w$]+\s*,?\s*)?(?:\{[^}]*\}|\*\s*(?:as\s+[\w$]+)?)?\s*(?:from\s*)?(["'`])([^"'`\s]+)\1/g;
/** Literal dynamic imports: `import("./x.js")`, `import('./x.js')`, import(`./x.js`). */
const DYNAMIC_IMPORT = /\bimport\(\s*(["'`])([^"'`$\s]+)\1\s*\)/g;
/** Specifiers that name a file: relative or root-relative. Anything else in a browser chunk is reported. */
const FILE_SPECIFIER = /^(?:\.{1,2}\/|\/(?!\/))/;
/** A specifier that is clearly not a module reference (a string that merely followed `import`). */
const NOT_A_SPECIFIER = /^(?:meta\b|\.?$)/;

/**
 * Same-origin module URLs a page makes the browser load: every `<script type=module src>` and every
 * `<astro-island>`'s component-url, renderer-url and before-hydration-url, deduplicated, in document
 * order. Cross-origin URLs are kept too (the audit rejects them).
 */
export function listPageModuleUrls(document: Document): readonly string[] {
  const scriptUrls = [...document.querySelectorAll('script[type="module"][src]')].map(
    (script) => script.getAttribute('src') ?? '',
  );
  const islandUrls = [...document.querySelectorAll('astro-island')].flatMap((island) =>
    ISLAND_MODULE_ATTRIBUTES.flatMap((attribute) => {
      const value = island.getAttribute(attribute);
      return value === null || value === '' ? [] : [value];
    }),
  );
  return [...new Set([...scriptUrls, ...islandUrls].filter((url) => url !== ''))];
}

/** Every import specifier in `source`, static and literal dynamic, in source order of each kind. */
export function listImportSpecifiers(source: string): readonly string[] {
  const specifiers = [...source.matchAll(STATIC_IMPORT), ...source.matchAll(DYNAMIC_IMPORT)]
    .map((match) => match[2] ?? '')
    .filter((specifier) => !NOT_A_SPECIFIER.test(specifier));
  return [...new Set(specifiers)];
}

/** A file specifier resolved against the file that imports it, as a site path; undefined otherwise. */
function resolveSpecifier(specifier: string, fromPath: string): string | undefined {
  if (!FILE_SPECIFIER.test(specifier)) {
    return undefined;
  }
  if (specifier.startsWith('/')) {
    return toSiteFilePath(specifier);
  }
  const resolved = new URL(specifier, new URL(`file:///${fromPath}`));
  return decodeURIComponent(resolved.pathname.slice(1));
}

export interface ModuleClosure {
  /** Every reachable file, entries first, each once. */
  readonly files: readonly string[];
  /** Specifiers that resolve to no built file (or are not file specifiers): the audit fails on them. */
  readonly unresolved: readonly { readonly from: string; readonly specifier: string }[];
}

/**
 * Transitive closure over static imports, re-exports and literal dynamic imports, resolved against
 * each file, deduplicated, cycles followed once. An entry or specifier that resolves to no file is
 * reported, never silently dropped.
 */
export function collectModuleClosure(
  site: BuiltSite,
  entryPaths: readonly string[],
): ModuleClosure {
  const files: string[] = [];
  const unresolved: { readonly from: string; readonly specifier: string }[] = [];
  const seen = new Set<string>();
  const queue: string[] = [];
  for (const entry of entryPaths) {
    if (!site.files.has(entry)) {
      unresolved.push({ from: '(page)', specifier: entry });
    } else if (!seen.has(entry)) {
      seen.add(entry);
      queue.push(entry);
    }
  }
  for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
    files.push(next);
    for (const specifier of listImportSpecifiers(readText(site, next) ?? '')) {
      const target = resolveSpecifier(specifier, next);
      if (target === undefined || !site.files.has(target)) {
        unresolved.push({ from: next, specifier });
      } else if (!seen.has(target)) {
        seen.add(target);
        queue.push(target);
      }
    }
  }
  return { files, unresolved };
}

/**
 * The page's module URLs as site paths, and the cross-origin ones apart: `toSiteFilePath` refuses
 * anything that is not a same-origin absolute path.
 */
export function partitionPageModuleUrls(urls: readonly string[]): {
  readonly sitePaths: readonly string[];
  readonly crossOrigin: readonly string[];
} {
  const sitePaths: string[] = [];
  const crossOrigin: string[] = [];
  for (const url of urls) {
    const path = toSiteFilePath(url);
    if (path === undefined) {
      crossOrigin.push(url);
    } else {
      sitePaths.push(path);
    }
  }
  return { sitePaths, crossOrigin };
}
