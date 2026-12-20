/**
 * `web-check` step: page weight per page type. For each page, gzip level 9 of the HTML plus each
 * linked same-origin stylesheet and every module the page loads (module scripts and Astro island
 * component, renderer and before-hydration modules, with their imports followed transitively) must
 * fit the type's document budget; the latin woff2 files its stylesheets reference must fit the font
 * budget (woff2 is already compressed, so raw bytes). Pure core plus a thin command.
 */
import { gzipSync } from 'node:zlib';
import {
  BYTES_PER_KIBIBYTE,
  classifyBuiltPageAgainst,
  PAGE_TYPES,
  type PageTypeDefinition,
} from '../src/server/page-types.js';
import {
  type BuiltSite,
  iterateBuiltPages,
  readBuiltSite,
  readText,
  toSiteFilePath,
} from './built-site.js';
import { collectModuleClosure, partitionPageModuleUrls } from './island-assets.js';
import { extractPageFacts } from './page-facts.js';
import { runWebScript } from './run-web-script.js';

const GZIP_LEVEL = 9;
/** 'A': a page's font cost is the files serving the latin subset (others download on demand). */
const LATIN_PROBE_CODE_POINT = 0x41;
const FONT_FACE_BLOCK = /@font-face\s*\{([^}]*)\}/g;

export interface PageWeight<Name extends string = string> {
  readonly relativePath: string;
  readonly pageType: Name;
  readonly documentBytes: number;
  readonly fontBytes: number;
  readonly documentBudgetBytes: number;
  readonly fontBudgetBytes: number;
}

export interface WeightFailure {
  readonly relativePath: string;
  readonly detail: string;
}

const textEncoder = new TextEncoder();

/** True when a CSS unicode-range ('U+0000-00FF,U+0131') covers the code point; absent covers all. */
export function unicodeRangeCovers(unicodeRange: string | undefined, codePoint: number): boolean {
  if (unicodeRange === undefined) {
    return true;
  }
  return unicodeRange.split(',').some((part) => {
    const match = /^\s*U\+([0-9A-F?]+)(?:-([0-9A-F]+))?\s*$/i.exec(part);
    if (match === null) {
      return false;
    }
    const startText = match[1] ?? '';
    const low = Number.parseInt(startText.replaceAll('?', '0'), 16);
    const high = Number.parseInt(match[2] ?? startText.replaceAll('?', 'F'), 16);
    return codePoint >= low && codePoint <= high;
  });
}

/** Site paths of the woff2 files a stylesheet's @font-face rules use for the latin subset. */
export function latinFontFiles(css: string, stylesheetPath: string): readonly string[] {
  return [...css.matchAll(FONT_FACE_BLOCK)].flatMap((match) => {
    const body = match[1] ?? '';
    const range = /unicode-range\s*:\s*([^;]+)/i.exec(body)?.[1];
    if (!unicodeRangeCovers(range, LATIN_PROBE_CODE_POINT)) {
      return [];
    }
    return [...body.matchAll(/url\(\s*["']?([^"')]+\.woff2)["']?\s*\)/g)].flatMap((url) =>
      resolveAssetPath(url[1] ?? '', stylesheetPath),
    );
  });
}

/** A url() reference, made a site path relative to the file that references it. */
function resolveAssetPath(reference: string, fromPath: string): readonly string[] {
  if (reference.startsWith('/')) {
    const path = toSiteFilePath(reference);
    return path === undefined ? [] : [path];
  }
  if (/^[a-z]+:/i.test(reference)) {
    return [];
  }
  const base = new URL(`file:///${fromPath}`);
  return [decodeURIComponent(new URL(reference, base).pathname.slice(1))];
}

/**
 * gzip level 9 output length of `bytes`. One-shot on purpose: the compressed buffer is dropped as
 * soon as it is measured, and the input is a single file already in memory, so a stream would add
 * an async boundary without lowering the peak.
 */
export function gzipByteLength(bytes: Uint8Array): number {
  return gzipSync(bytes, { level: GZIP_LEVEL }).length;
}

/**
 * Memoised gzip lengths of a site's linked files (stylesheets and chunks are shared by every page,
 * so each is compressed once per run, not once per page). Missing files measure zero.
 */
export interface LinkedFileMeasure {
  gzipByteLength(relativePath: string): number;
  rawByteLength(relativePath: string): number;
  text(relativePath: string): string;
  /**
   * Every file the given module entries load, transitively (island-assets collectModuleClosure),
   * memoised per entry set: pages of one type share their islands, so each closure is walked once.
   */
  moduleClosure(entryPaths: readonly string[]): readonly string[];
}

export function createLinkedFileMeasure(site: BuiltSite): LinkedFileMeasure {
  const gzipLengths = new Map<string, number>();
  const texts = new Map<string, string>();
  const closures = new Map<string, readonly string[]>();
  return {
    moduleClosure(entryPaths) {
      const key = entryPaths.join('\n');
      const known = closures.get(key);
      if (known !== undefined) {
        return known;
      }
      const files = collectModuleClosure(site, entryPaths).files;
      closures.set(key, files);
      return files;
    },
    gzipByteLength(relativePath) {
      const known = gzipLengths.get(relativePath);
      if (known !== undefined) {
        return known;
      }
      const bytes = site.files.get(relativePath);
      const length = bytes === undefined ? 0 : gzipByteLength(bytes);
      gzipLengths.set(relativePath, length);
      return length;
    },
    rawByteLength(relativePath) {
      return site.files.get(relativePath)?.byteLength ?? 0;
    },
    text(relativePath) {
      const known = texts.get(relativePath);
      if (known !== undefined) {
        return known;
      }
      const text = readText(site, relativePath) ?? '';
      texts.set(relativePath, text);
      return text;
    },
  };
}

const sitePaths = (urls: readonly string[]): readonly string[] =>
  urls.flatMap((url) => {
    const path = toSiteFilePath(url);
    return path === undefined ? [] : [path];
  });

/** The weight of one classified page. Missing referenced files count as zero (the audit reports them). */
export function measurePageWeight<Name extends string>(
  site: BuiltSite,
  relativePath: string,
  html: string,
  pageType: Name,
  definition: PageTypeDefinition,
  linkedFiles: LinkedFileMeasure = createLinkedFileMeasure(site),
): PageWeight<Name> {
  const page = extractPageFacts(html);
  const stylesheets = sitePaths(page.stylesheetHrefs);
  const modules = linkedFiles.moduleClosure(partitionPageModuleUrls(page.moduleUrls).sitePaths);
  const linked = [...new Set([...stylesheets, ...modules])];
  const documentBytes =
    gzipByteLength(textEncoder.encode(html)) +
    linked.reduce((sum, path) => sum + linkedFiles.gzipByteLength(path), 0);
  const fontFiles = [
    ...new Set(stylesheets.flatMap((path) => latinFontFiles(linkedFiles.text(path), path))),
  ];
  const fontBytes = fontFiles.reduce((sum, path) => sum + linkedFiles.rawByteLength(path), 0);
  return {
    relativePath,
    pageType,
    documentBytes,
    fontBytes,
    documentBudgetBytes: definition.documentBudgetKibibytes * BYTES_PER_KIBIBYTE,
    fontBudgetBytes: definition.fontBudgetKibibytes * BYTES_PER_KIBIBYTE,
  };
}

export interface WeightReport<Name extends string> {
  /** The heaviest page (by document bytes) of each page type, in order of first appearance. */
  readonly weights: readonly PageWeight<Name>[];
  readonly failures: readonly WeightFailure[];
}

/**
 * Measures every page, one at a time, keeping its failures and only the heaviest weight per page
 * type; unclassified pages fail here too, so no page escapes a budget.
 */
export function checkPageWeights<Name extends string>(
  site: BuiltSite,
  pageTypes: Readonly<Record<Name, PageTypeDefinition>>,
): WeightReport<Name> {
  const heaviestByType = new Map<Name, PageWeight<Name>>();
  const failures: WeightFailure[] = [];
  const linkedFiles = createLinkedFileMeasure(site);
  for (const { relativePath, html } of iterateBuiltPages(site)) {
    const classified = classifyBuiltPageAgainst(relativePath, pageTypes);
    if (classified.kind !== 'classified') {
      failures.push({ relativePath, detail: `${classified.kind} page: no budget applies` });
      continue;
    }
    const weight = measurePageWeight(
      site,
      relativePath,
      html,
      classified.pageType,
      pageTypes[classified.pageType],
      linkedFiles,
    );
    const heaviest = heaviestByType.get(weight.pageType);
    if (heaviest === undefined || weight.documentBytes > heaviest.documentBytes) {
      heaviestByType.set(weight.pageType, weight);
    }
    if (weight.documentBytes > weight.documentBudgetBytes) {
      failures.push({
        relativePath,
        detail: `document ${weight.documentBytes} B gzip > ${weight.documentBudgetBytes} B budget (${weight.pageType})`,
      });
    }
    if (weight.fontBytes > weight.fontBudgetBytes) {
      failures.push({
        relativePath,
        detail: `fonts ${weight.fontBytes} B > ${weight.fontBudgetBytes} B budget (${weight.pageType})`,
      });
    }
  }
  return { weights: [...heaviestByType.values()], failures };
}

const kibibytes = (bytes: number): string => (bytes / BYTES_PER_KIBIBYTE).toFixed(1);

/** One line per page type: the heaviest page's numbers against the budgets. */
export function formatWeightTable<Name extends string>(
  weights: readonly PageWeight<Name>[],
): string {
  const heaviestByType = new Map<Name, PageWeight<Name>>();
  for (const weight of weights) {
    const current = heaviestByType.get(weight.pageType);
    if (current === undefined || weight.documentBytes > current.documentBytes) {
      heaviestByType.set(weight.pageType, weight);
    }
  }
  return [...heaviestByType.values()]
    .map(
      (weight) =>
        `  ${weight.pageType}: document ${kibibytes(weight.documentBytes)}/${kibibytes(weight.documentBudgetBytes)} KiB, fonts ${kibibytes(weight.fontBytes)}/${kibibytes(weight.fontBudgetBytes)} KiB (heaviest: ${weight.relativePath})`,
    )
    .join('\n');
}

const isDirectRun = process.argv[1]?.endsWith('check-page-weight.ts') === true;
if (isDirectRun) {
  runWebScript(async () => {
    const directory = process.argv[2];
    if (directory === undefined) {
      throw new Error('usage: check-page-weight.ts <dist/client directory>');
    }
    const { weights, failures } = checkPageWeights(await readBuiltSite(directory), PAGE_TYPES);
    console.error('page weight (gzip level 9; fonts are woff2 bytes):');
    console.error(formatWeightTable(weights));
    if (failures.length > 0) {
      console.error(`check-page-weight: ${failures.length} failure(s):`);
      console.error(
        failures.map((failure) => `  ${failure.relativePath}: ${failure.detail}`).join('\n'),
      );
      process.exitCode = 1;
    }
  });
}
