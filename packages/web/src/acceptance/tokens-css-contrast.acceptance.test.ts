/**
 * Independent acceptance check of the shipped stylesheet (not the TypeScript token table): parses the
 * committed tokens.css, computes WCAG 2 contrast with culori (a different implementation from
 * src/design/oklch-contrast.ts) for every semantic pair in light and dark, including the focus ring
 * and the input border, and pins that tokens.css agrees with design-tokens.ts value for value.
 */
import { readFile } from 'node:fs/promises';
import { formatHex, parse, wcagContrast } from 'culori';
import { describe, expect, it } from 'vitest';
import { DARK_TOKENS, LIGHT_TOKENS, TOKEN_NAMES } from '../design/design-tokens.js';
import { TOKENS_CSS_PATH } from '../design/tokens-css-path.js';

const TEXT_MINIMUM = 4.5;
const NON_TEXT_MINIMUM = 3;

type TokenValues = Readonly<Record<string, string>>;

function declarationsIn(block: string): TokenValues {
  return Object.fromEntries(
    [...block.matchAll(/--([a-z-]+):\s*([^;]+);/g)].map((match) => [
      match[1] ?? '',
      match[2] ?? '',
    ]),
  );
}

/** The body of the first `{ ... }` that follows `opening` (no nested braces expected inside). */
function blockAfter(css: string, opening: string): string {
  const start = css.indexOf(opening);
  if (start === -1) {
    throw new Error(`tokens.css has no block starting ${opening}`);
  }
  const bodyStart = start + opening.length;
  return css.slice(bodyStart, css.indexOf('}', bodyStart));
}

async function loadSchemes(): Promise<{
  light: TokenValues;
  darkMedia: TokenValues;
  darkAttribute: TokenValues;
}> {
  const css = await readFile(TOKENS_CSS_PATH, 'utf8');
  return {
    light: declarationsIn(blockAfter(css, ':root {')),
    darkMedia: declarationsIn(blockAfter(css, ":root:not([data-theme='light']) {")),
    darkAttribute: declarationsIn(
      blockAfter(css, ":root[data-theme='dark'] {\n  color-scheme: dark;"),
    ),
  };
}

function ratio(tokens: TokenValues, foreground: string, background: string): number {
  const fg = parse(tokens[foreground] ?? '');
  const bg = parse(tokens[background] ?? '');
  if (fg === undefined || bg === undefined) {
    throw new Error(`unparseable colour for ${foreground}/${background}`);
  }
  return wcagContrast(formatHex(fg), formatHex(bg));
}

const TEXT_PAIRS = [
  ['foreground', 'background'],
  ['foreground', 'card'],
  ['foreground', 'muted'],
  ['foreground', 'secondary'],
  ['foreground', 'accent'],
  ['card-foreground', 'card'],
  ['popover-foreground', 'popover'],
  ['primary-foreground', 'primary'],
  ['secondary-foreground', 'secondary'],
  ['accent-foreground', 'accent'],
  ['muted-foreground', 'background'],
  ['muted-foreground', 'card'],
  ['muted-foreground', 'muted'],
  ['destructive-foreground', 'destructive'],
  ['destructive', 'background'],
  ['destructive', 'card'],
  ['link', 'background'],
  ['link', 'card'],
  ['link', 'muted'],
] as const;

const NON_TEXT_PAIRS = [
  ['input', 'background'],
  ['input', 'card'],
  ['ring', 'background'],
  ['ring', 'card'],
  ['ring', 'muted'],
  ['primary', 'background'],
] as const;

describe('tokens.css as shipped (M2-04 acceptance: AA contrast in both colour schemes)', () => {
  it('defines every token in light, dark by media query, and dark by attribute', async () => {
    const { light, darkMedia, darkAttribute } = await loadSchemes();
    for (const name of TOKEN_NAMES) {
      expect(light[name], `light --${name}`).toBeDefined();
      expect(darkMedia[name], `dark(media) --${name}`).toBeDefined();
      expect(darkAttribute[name], `dark(attr) --${name}`).toBeDefined();
    }
  });

  it('agrees with design-tokens.ts value for value (drift detector)', async () => {
    const { light, darkMedia, darkAttribute } = await loadSchemes();
    for (const name of TOKEN_NAMES) {
      expect(light[name], `light ${name}`).toBe(LIGHT_TOKENS[name]);
      expect(darkMedia[name], `dark ${name}`).toBe(DARK_TOKENS[name]);
      expect(darkAttribute[name], `dark attr ${name}`).toBe(DARK_TOKENS[name]);
    }
  });

  it.each(['light', 'darkMedia', 'darkAttribute'] as const)(
    '%s: text pairs reach 4.5:1',
    async (scheme) => {
      const tokens = (await loadSchemes())[scheme];
      const failures = TEXT_PAIRS.map(([fg, bg]) => ({
        pair: `${fg}/${bg}`,
        value: ratio(tokens, fg, bg),
      }))
        .filter(({ value }) => value < TEXT_MINIMUM)
        .map(({ pair, value }) => `${pair} ${value.toFixed(2)}`);
      expect(failures).toEqual([]);
    },
  );

  it.each(['light', 'darkMedia', 'darkAttribute'] as const)(
    '%s: input border, focus ring and primary fill reach 3:1',
    async (scheme) => {
      const tokens = (await loadSchemes())[scheme];
      const failures = NON_TEXT_PAIRS.map(([fg, bg]) => ({
        pair: `${fg}/${bg}`,
        value: ratio(tokens, fg, bg),
      }))
        .filter(({ value }) => value < NON_TEXT_MINIMUM)
        .map(({ pair, value }) => `${pair} ${value.toFixed(2)}`);
      expect(failures).toEqual([]);
    },
  );

  it('the checker is not vacuous: a light-grey ring would fail', () => {
    expect(
      ratio({ ring: 'oklch(0.85 0 0)', background: 'oklch(1 0 0)' }, 'ring', 'background'),
    ).toBeLessThan(NON_TEXT_MINIMUM);
  });
});
