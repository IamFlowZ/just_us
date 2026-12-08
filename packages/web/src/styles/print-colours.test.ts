/**
 * Print gets black on white whatever the screen scheme (review finding): the OS dark scheme in
 * tokens.css is screen-only, and the print block in global.css also covers the [data-theme] hook,
 * whose selector would otherwise outrank the print block's plain :root.
 */
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { TOKENS_CSS_PATH } from '../design/tokens-css-path.js';

const GLOBAL_CSS_PATH = fileURLToPath(new URL('./global.css', import.meta.url));

describe('print colours', () => {
  it('tokens.css puts every OS dark-scheme rule behind a screen media query', async () => {
    const tokens = await readFile(TOKENS_CSS_PATH, 'utf8');
    const darkSchemeQueries = [...tokens.matchAll(/@media[^{]*prefers-color-scheme: dark[^{]*\{/g)];
    expect(darkSchemeQueries.length).toBeGreaterThan(0);
    for (const [query] of darkSchemeQueries) {
      expect(query).toMatch(/^@media screen and /);
    }
  });

  it('global.css dark utilities are screen-only too', async () => {
    const global = await readFile(GLOBAL_CSS_PATH, 'utf8');
    expect(global).not.toMatch(/@media \(prefers-color-scheme/);
  });

  it('the print block sets black on white for :root and for :root[data-theme]', async () => {
    const global = await readFile(GLOBAL_CSS_PATH, 'utf8');
    const printStart = global.indexOf('@media print {');
    expect(printStart).toBeGreaterThan(global.indexOf('@import "./tokens.css"'));
    const printBlock = global.slice(printStart, global.indexOf('}', printStart));
    expect(printBlock).toMatch(/:root,\s*:root\[data-theme\] \{/);
    expect(printBlock).toContain('--background: oklch(1 0 0);');
    expect(printBlock).toContain('--foreground: oklch(0 0 0);');
  });
});
