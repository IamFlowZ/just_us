import { posix } from 'node:path';

/** The `@/` alias (tsconfig paths, Vite) resolves to the source root. */
const SOURCE_ALIAS = '@/';
const TEMPLATE_IMPORT =
  /\bfrom\s+'([^']+\.(?:astro|vue))'|\bimport\(\s*'([^']+\.(?:astro|vue))'\s*\)/g;

/**
 * Pure: the source-root-relative paths (posix, e.g. `pages/index.astro`) of every .astro or .vue
 * file that `source` imports, resolving `./`, `../` and `@/` against `testPath` (itself relative
 * to the source root). Bare package specifiers are ignored. Matching on the resolved path, not the
 * file name, keeps `pages/legislators/index.astro` from counting as covered by `pages/index.astro`.
 */
export function listImportedTemplates(testPath: string, source: string): ReadonlySet<string> {
  const testDirectory = posix.dirname(testPath);
  const resolved = [...source.matchAll(TEMPLATE_IMPORT)].flatMap((match) => {
    const specifier = match[1] ?? match[2] ?? '';
    if (specifier.startsWith(SOURCE_ALIAS)) {
      return [posix.normalize(specifier.slice(SOURCE_ALIAS.length))];
    }
    if (specifier.startsWith('./') || specifier.startsWith('../')) {
      return [posix.normalize(posix.join(testDirectory, specifier))];
    }
    return [];
  });
  return new Set(resolved);
}
