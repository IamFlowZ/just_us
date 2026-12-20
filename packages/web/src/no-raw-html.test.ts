/**
 * S5: no template can turn stored text into markup. Astro's set:html, the DOM's innerHTML and Vue's
 * v-html are the only doors; none may appear in any template under src/ (M2-07 §4.5).
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const SOURCE_ROOT = fileURLToPath(new URL('.', import.meta.url));
const TEMPLATE_EXTENSION = /\.(astro|vue)$/;
const RAW_HTML_DOORS = ['set:html', 'innerHTML', 'v-html'] as const;

const templates = readdirSync(SOURCE_ROOT, { recursive: true, withFileTypes: true })
  .filter((entry) => entry.isFile() && TEMPLATE_EXTENSION.test(entry.name))
  .map((entry) => relative(SOURCE_ROOT, join(entry.parentPath, entry.name)));

describe('no raw HTML in templates (S5)', () => {
  it('finds the bill page templates', () => {
    expect(templates).toEqual(
      expect.arrayContaining([
        'components/bill/summary-body.astro',
        'components/bill/summary-inlines.astro',
      ]),
    );
  });

  it.each(templates)('%s uses none of set:html, innerHTML, v-html', (template) => {
    const source = readFileSync(join(SOURCE_ROOT, template), 'utf8');
    for (const door of RAW_HTML_DOORS) {
      expect(source.includes(door), `${template} contains ${door}`).toBe(false);
    }
  });
});
