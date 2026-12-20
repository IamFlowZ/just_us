/**
 * The built site as data: every file under dist/client by its relative path (forward slashes).
 * The audit and weight checks are pure functions over this. readBuiltSite lists the directory once
 * and reads each file only when asked for it, so a check that visits pages one at a time holds one
 * page in memory, not the whole site (M2-16: 6,372 pages exhausted the default heap).
 */
import { readFileSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';

export interface BuiltSite {
  /** File contents keyed by path relative to dist/client, e.g. 'index.html', '_astro/x.css'. */
  readonly files: ReadonlyMap<string, Uint8Array>;
}

export interface BuiltPage {
  readonly relativePath: string;
  readonly html: string;
}

const HTML_EXTENSION = '.html';
/**
 * Non-HTML files (stylesheets, chunks, fonts) are read by every page that links them, so they are
 * kept after the first read, up to this many bytes in total; pages are never kept.
 */
const ASSET_CACHE_BUDGET_BYTES = 64 * 1024 * 1024;
const textDecoder = new TextDecoder();

/**
 * A read-only map over a directory listing: membership and keys come from the listing, values are
 * read from disk on demand. The asset cache is private memoisation; callers see an immutable map.
 */
class DirectoryFileMap implements ReadonlyMap<string, Uint8Array> {
  readonly #directory: string;
  readonly #relativePaths: ReadonlySet<string>;
  readonly #assetCache = new Map<string, Uint8Array>();
  #assetCacheBytes = 0;

  constructor(directory: string, sortedRelativePaths: readonly string[]) {
    this.#directory = directory;
    this.#relativePaths = new Set(sortedRelativePaths);
  }

  get size(): number {
    return this.#relativePaths.size;
  }

  has(relativePath: string): boolean {
    return this.#relativePaths.has(relativePath);
  }

  get(relativePath: string): Uint8Array | undefined {
    if (!this.#relativePaths.has(relativePath)) {
      return undefined;
    }
    const cached = this.#assetCache.get(relativePath);
    if (cached !== undefined) {
      return cached;
    }
    const bytes = new Uint8Array(readFileSync(join(this.#directory, relativePath)));
    const cacheable =
      !relativePath.endsWith(HTML_EXTENSION) &&
      this.#assetCacheBytes + bytes.byteLength <= ASSET_CACHE_BUDGET_BYTES;
    if (cacheable) {
      this.#assetCache.set(relativePath, bytes);
      this.#assetCacheBytes += bytes.byteLength;
    }
    return bytes;
  }

  *keys(): MapIterator<string> {
    yield* this.#relativePaths;
  }

  /** Reads every file of the site (assets are cached, pages are not); checks iterate pages instead. */
  *values(): MapIterator<Uint8Array> {
    for (const [, bytes] of this.entries()) {
      yield bytes;
    }
  }

  /** Reads every file of the site (assets are cached, pages are not); checks iterate pages instead. */
  *entries(): MapIterator<[string, Uint8Array]> {
    for (const relativePath of this.#relativePaths) {
      yield [relativePath, this.#readKnown(relativePath)];
    }
  }

  [Symbol.iterator](): MapIterator<[string, Uint8Array]> {
    return this.entries();
  }

  /** Reads every file of the site (assets are cached, pages are not); checks iterate pages instead. */
  forEach(
    callback: (value: Uint8Array, key: string, map: ReadonlyMap<string, Uint8Array>) => void,
    thisArgument?: unknown,
  ): void {
    for (const [relativePath, bytes] of this.entries()) {
      callback.call(thisArgument, bytes, relativePath, this);
    }
  }

  #readKnown(relativePath: string): Uint8Array {
    const bytes = this.get(relativePath);
    if (bytes === undefined) {
      throw new Error(`listed file ${relativePath} vanished from the listing`);
    }
    return bytes;
  }
}

/** Lists every file under `distClientDirectory`; contents are read when a check asks for them. */
export async function readBuiltSite(distClientDirectory: string): Promise<BuiltSite> {
  const entries = await readdir(distClientDirectory, { recursive: true, withFileTypes: true });
  const relativePaths = entries
    .filter((entry) => entry.isFile())
    .map((entry) =>
      relative(distClientDirectory, join(entry.parentPath, entry.name)).split(sep).join('/'),
    )
    .sort((left, right) => (left < right ? -1 : 1));
  return { files: new DirectoryFileMap(distClientDirectory, relativePaths) };
}

/** Builds a site from text contents, for tests. */
export function builtSiteFromText(files: Readonly<Record<string, string>>): BuiltSite {
  const encoder = new TextEncoder();
  return {
    files: new Map(Object.entries(files).map(([path, text]) => [path, encoder.encode(text)])),
  };
}

export function readText(site: BuiltSite, relativePath: string): string | undefined {
  const bytes = site.files.get(relativePath);
  return bytes === undefined ? undefined : textDecoder.decode(bytes);
}

/** Every HTML page of the site, all read at once (small sites and tests; checks use iterateBuiltPages). */
export function listBuiltPages(site: BuiltSite): readonly BuiltPage[] {
  return [...site.files.keys()]
    .filter((path) => path.endsWith(HTML_EXTENSION))
    .map((relativePath) => ({ relativePath, html: readText(site, relativePath) ?? '' }));
}

/**
 * The file a same-origin absolute URL path refers to, or undefined when it is not same-origin
 * ('//host', 'https:'), e.g. '/_astro/a.css?v=1' → '_astro/a.css'.
 */
export function toSiteFilePath(urlPath: string): string | undefined {
  if (!urlPath.startsWith('/') || urlPath.startsWith('//')) {
    return undefined;
  }
  const withoutQuery = urlPath.split(/[?#]/)[0] ?? '';
  return decodeURIComponent(withoutQuery.slice(1));
}

/** The relative path of every HTML page of the site, in listing order, without reading any page. */
export function listBuiltPagePaths(site: BuiltSite): readonly string[] {
  return [...site.files.keys()].filter((path) => path.endsWith(HTML_EXTENSION));
}

/** Every HTML page of the site, read one at a time as the caller advances (flat memory). */
export function* iterateBuiltPages(site: BuiltSite): Generator<BuiltPage> {
  for (const relativePath of listBuiltPagePaths(site)) {
    yield { relativePath, html: readText(site, relativePath) ?? '' };
  }
}
