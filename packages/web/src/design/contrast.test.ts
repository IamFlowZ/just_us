import { describe, expect, it } from 'vitest';
import {
  CONTRAST_KIND,
  CONTRAST_REQUIREMENTS,
  describeContrastResult,
  evaluateContrast,
  MINIMUM_RATIO,
} from './contrast-requirements.js';
import {
  COLOUR_MODES,
  DARK_TOKENS,
  LIGHT_TOKENS,
  TOKEN_NAMES,
  TOKENS_BY_MODE,
} from './design-tokens.js';
import { isInsideSrgbGamut } from './oklch-contrast.js';

describe('design tokens meet WCAG AA in light and dark (M2-04)', () => {
  const results = evaluateContrast(LIGHT_TOKENS, DARK_TOKENS);

  it('checks every requirement in both modes', () => {
    expect(results).toHaveLength(CONTRAST_REQUIREMENTS.length * COLOUR_MODES.length);
  });

  it.each(results.map((result) => [describeContrastResult(result), result] as const))(
    '%s',
    (_description, result) => {
      expect(result.ratio).toBeGreaterThanOrEqual(MINIMUM_RATIO[result.kind]);
    },
  );

  it('fails a pair that misses its minimum (the check is not vacuous)', () => {
    const washedOut = { ...LIGHT_TOKENS, 'muted-foreground': 'oklch(0.75 0 0)' } as const;
    const failing = evaluateContrast(washedOut, DARK_TOKENS).filter((result) => !result.passes);
    expect(
      failing.map((result) => `${result.mode} ${result.foreground}/${result.background}`),
    ).toEqual(['light muted-foreground/muted', 'light muted-foreground/background']);
  });

  it('holds text pairs to 4.5:1 and control boundaries and focus to 3:1', () => {
    expect(MINIMUM_RATIO[CONTRAST_KIND.text]).toBe(4.5);
    expect(MINIMUM_RATIO[CONTRAST_KIND.nonText]).toBe(3);
    const nonTextPairs = CONTRAST_REQUIREMENTS.filter(
      (requirement) => requirement.kind === CONTRAST_KIND.nonText,
    ).map((requirement) => `${requirement.foreground}/${requirement.background}`);
    expect(nonTextPairs).toEqual(
      expect.arrayContaining(['input/background', 'input/card', 'ring/background', 'ring/card']),
    );
  });

  it('never uses the decorative border token for a requirement', () => {
    const tokensUsed = CONTRAST_REQUIREMENTS.flatMap((requirement) => [
      requirement.foreground,
      requirement.background,
    ]);
    expect(tokensUsed).not.toContain('border');
  });
});

describe('token sets', () => {
  it.each(COLOUR_MODES)('%s defines exactly TOKEN_NAMES', (mode) => {
    expect(Object.keys(TOKENS_BY_MODE[mode]).sort()).toEqual([...TOKEN_NAMES].sort());
  });

  it.each(
    COLOUR_MODES.flatMap((mode) =>
      TOKEN_NAMES.map((name) => [mode, name, TOKENS_BY_MODE[mode][name]] as const),
    ),
  )('%s %s (%s) is inside the sRGB gamut', (_mode, _name, colour) => {
    expect(isInsideSrgbGamut(colour)).toBe(true);
  });
});
