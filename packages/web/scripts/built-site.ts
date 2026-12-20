/**
 * The built site as data: every file under dist/client by its relative path (forward slashes).
 * The audit and weight checks are pure functions over this; readBuiltSite is the only I/O.
 */
import { readdir, readFile } from 'node:fs/promises';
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
const textDecoder = new TextDecoder();

/** Reads every file under `distClientDirectory`. */
export async function readBuiltSite(distClientDirectory: string): Promise<BuiltSite> {
  const entries = await readdir(distClientDirectory, { recursive: true, withFileTypes: true });
  const files = await Promise.all(
    entries
      .filter((entry) => entry.isFile())
      .map(async (entry) => {
        const absolutePath = join(entry.parentPath, entry.name);
        const relativePath = relative(distClientDirectory, absolutePath).split(sep).join('/');
        return [relativePath, new Uint8Array(await readFile(absolutePath))] as const;
      }),
  );
  return { files: new Map(files.sort(([left], [right]) => (left < right ? -1 : 1))) };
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

/** Every HTML page of the site. */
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

/** The relative path of every HTML page of the site, sorted, without reading any page. */
export function listBuiltPagePaths(site: BuiltSite): readonly string[] {
  return [...site.files.keys()].filter((path) => path.endsWith(HTML_EXTENSION));
}
