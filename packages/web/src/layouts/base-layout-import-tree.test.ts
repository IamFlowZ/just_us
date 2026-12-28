/**
 * The base layout also renders the on-demand results page, so nothing it imports may reach the image
 * renderer: the web server would then load sharp and a font parser to answer an address lookup (M2-29
 * T14). This guards the import, not the packages: astro installs sharp and fontkitten there anyway.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const SOURCE_ROOT = fileURLToPath(new URL('..', import.meta.url));
const BASE_LAYOUT = 'layouts/base-layout.astro';
const BUILD_ONLY_PACKAGES = ['sharp', 'fontkitten', 'culori'] as const;
const SOURCE_ALIAS = '@/';
/** `import … from 'x'`, `export … from 'x'`, `import 'x'` and `import('x')`, but not `import type`. */
const RUNTIME_IMPORT =
  /(?:^|\n)\s*(?:import|export)\s+(?!type\b)(?:[^'";]*?\bfrom\s+)?'([^']+)'|\bimport\(\s*'([^']+)'/g;

function resolveSourceFile(importer: string, specifier: string): string | undefined {
  const base = specifier.startsWith(SOURCE_ALIAS)
    ? join(SOURCE_ROOT, specifier.slice(SOURCE_ALIAS.length))
    : join(SOURCE_ROOT, dirname(importer), specifier);
  const found = [base, base.replace(/\.js$/, '.ts'), `${base}.ts`, join(base, 'index.ts')].find(
    (candidate) => /\.[a-z]+$/.test(candidate) && existsSync(candidate),
  );
  return found === undefined ? undefined : relative(SOURCE_ROOT, found);
}

/** Every source file and every package the entry reaches through runtime imports. */
function importTree(entry: string): {
  readonly files: ReadonlySet<string>;
  readonly packages: ReadonlySet<string>;
} {
  const files = new Set<string>([entry]);
  const packages = new Set<string>();
  for (const file of files) {
    const source = readFileSync(join(SOURCE_ROOT, file), 'utf8');
    for (const match of source.matchAll(RUNTIME_IMPORT)) {
      const specifier = match[1] ?? match[2] ?? '';
      if (!specifier.startsWith('.') && !specifier.startsWith(SOURCE_ALIAS)) {
        packages.add(specifier);
        continue;
      }
      const resolved = resolveSourceFile(file, specifier);
      if (resolved === undefined) {
        throw new Error(`${file} imports ${specifier}, which this test cannot resolve`);
      }
      // A Set iterates over entries added while it is being walked.
      files.add(resolved);
    }
  }
  return { files, packages };
}

describe("the base layout's import tree", () => {
  const tree = importTree(BASE_LAYOUT);

  it('is really followed: it reaches the tags, the icons and the card table', () => {
    expect([...tree.files]).toEqual(
      expect.arrayContaining([
        'components/share-tags.astro',
        'components/site-icons.astro',
        'server/share/share-head.ts',
        'server/share/share-cards.ts',
        'server/share/site-icon-files.ts',
      ]),
    );
    // The same walk finds the renderer from the image route, so a miss below means absence.
    const imageRoute = importTree('pages/share/[image].png.ts');
    expect([...imageRoute.packages]).toEqual(expect.arrayContaining(['sharp', 'fontkitten']));
  });

  it('never reaches the image renderer or a build-only package', () => {
    expect([...tree.files].filter((file) => file.startsWith('server/share-image/'))).toEqual([]);
    expect(BUILD_ONLY_PACKAGES.filter((name) => tree.packages.has(name))).toEqual([]);
  });
});
