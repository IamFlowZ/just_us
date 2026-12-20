/**
 * Every template has an axe test: a page, layout or component (.astro or .vue) that no
 * `*.a11y.test.ts` imports fails here, so a new template cannot merge unchecked. The shadcn-vue
 * copies under components/ui are covered together by components/ui/form-field.a11y.test.ts.
 */
import { readdir, readFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { listImportedTemplates } from './testing/imported-templates.js';

const SOURCE_ROOT = fileURLToPath(new URL('.', import.meta.url));
const TEMPLATE_DIRECTORIES = ['pages', 'layouts', 'components'] as const;
const TEMPLATE_EXTENSION = /\.(astro|vue)$/;
const A11Y_TEST_SUFFIX = '.a11y.test.ts';
const SHADCN_COPIES = /^components\/ui\//;

async function listFiles(directory: string): Promise<readonly string[]> {
  const entries = await readdir(directory, { recursive: true, withFileTypes: true });
  return entries
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name));
}

/** Source-root-relative, posix separators: the form listImportedTemplates returns. */
function toSourcePath(absolutePath: string): string {
  return relative(SOURCE_ROOT, absolutePath).split('\\').join('/');
}

describe('every template has an axe test (M2-04)', async () => {
  const sourceFiles = await listFiles(SOURCE_ROOT);
  const templates = (
    await Promise.all(
      TEMPLATE_DIRECTORIES.map((directory) => listFiles(join(SOURCE_ROOT, directory))),
    )
  )
    .flat()
    .map(toSourcePath)
    .filter((path) => TEMPLATE_EXTENSION.test(path) && !SHADCN_COPIES.test(path))
    .sort();
  const importedByA11yTests = new Set(
    (
      await Promise.all(
        sourceFiles
          .filter((path) => path.endsWith(A11Y_TEST_SUFFIX))
          .map(async (path) => [
            ...listImportedTemplates(toSourcePath(path), await readFile(path, 'utf8')),
          ]),
      )
    ).flat(),
  );

  it('finds the templates of the scaffold and the legislator page', () => {
    expect(templates).toEqual(
      expect.arrayContaining([
        'layouts/base-layout.astro',
        'pages/index.astro',
        'pages/404.astro',
        'pages/legislators/[slug].astro',
        'components/legislator/legislator-profile.astro',
        'components/legislator/sponsorship-group.astro',
        'components/legislator/recent-votes-table.astro',
        'pages/legislators/index.astro',
        'components/legislator-index/legislator-index-body.astro',
      ]),
    );
  });

  it.each(templates)('%s is imported by an a11y test', (template) => {
    expect(importedByA11yTests.has(template)).toBe(true);
  });
});
