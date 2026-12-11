import { describe, expect, it } from 'vitest';
import { listImportedTemplates } from './imported-templates.js';

describe('listImportedTemplates', () => {
  it('resolves ./ and ../ against the test file and @/ against the source root', () => {
    const source = [
      "import HomePage from './pages/index.astro';",
      "import BaseLayout from '@/layouts/base-layout.astro';",
      "import Footer from '../components/site-footer.astro';",
      "import Field from './field.vue';",
    ].join('\n');
    expect([...listImportedTemplates('layouts/nested.a11y.test.ts', source)].sort()).toEqual([
      'components/site-footer.astro',
      'layouts/base-layout.astro',
      'layouts/field.vue',
      'layouts/pages/index.astro',
    ]);
  });

  it('does not count a same-named template in another directory as imported', () => {
    const imported = listImportedTemplates(
      'pages.a11y.test.ts',
      "import HomePage from './pages/index.astro';",
    );
    expect(imported.has('pages/index.astro')).toBe(true);
    expect(imported.has('pages/legislators/index.astro')).toBe(false);
  });

  it('includes dynamic imports and ignores package specifiers and non-templates', () => {
    const source = [
      "const Page = await import('./pages/404.astro');",
      "import Thing from 'some-package/widget.vue';",
      "import { helper } from './helper.js';",
    ].join('\n');
    expect([...listImportedTemplates('pages.a11y.test.ts', source)]).toEqual(['pages/404.astro']);
  });
});
