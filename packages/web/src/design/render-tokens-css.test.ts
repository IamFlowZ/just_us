import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { DARK_TOKENS, LIGHT_TOKENS, TOKEN_NAMES } from './design-tokens.js';
import { renderTokensCss, TOKENS_CSS_HEADER } from './render-tokens-css.js';
import { TOKENS_CSS_PATH } from './tokens-css-path.js';

describe('renderTokensCss', () => {
  const css = renderTokensCss(LIGHT_TOKENS, DARK_TOKENS);

  it('starts with the generated-file header and ends with a newline', () => {
    expect(css.startsWith(TOKENS_CSS_HEADER)).toBe(true);
    expect(css.endsWith('}\n')).toBe(true);
  });

  it('follows the operating system: light on :root, dark under prefers-color-scheme', () => {
    expect(css).toContain(':root {\n  color-scheme: light dark;');
    expect(css).toContain(
      "@media (prefers-color-scheme: dark) {\n  :root:not([data-theme='light']) {\n    --background: oklch(0.145 0 0);",
    );
  });

  it('has both [data-theme] hooks for a future toggle', () => {
    expect(css).toContain(":root[data-theme='dark'] {\n  color-scheme: dark;");
    expect(css).toContain(":root[data-theme='light'] {\n  color-scheme: light;\n}");
  });

  it('declares every token three times: light, dark by media, dark by attribute', () => {
    for (const name of TOKEN_NAMES) {
      const occurrences = css.split(`--${name}:`).length - 1;
      expect(occurrences, name).toBe(3);
    }
  });
});

describe('the committed tokens.css', () => {
  it('equals the rendered tokens (run `just web-tokens` after editing design-tokens.ts)', async () => {
    const committed = await readFile(TOKENS_CSS_PATH, 'utf8');
    expect(committed).toBe(renderTokensCss(LIGHT_TOKENS, DARK_TOKENS));
  });
});
