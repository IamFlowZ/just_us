/**
 * Every foreground/background token pair the site paints, with the WCAG minimum it must meet.
 * evaluateContrast() checks them in both modes; contrast.test.ts fails on any miss.
 */
import { COLOUR_MODES, type ColourMode, type TokenName, type TokenSet } from './design-tokens.js';
import { contrastRatio } from './oklch-contrast.js';

export const CONTRAST_KIND = { text: 'text', nonText: 'non-text' } as const;
export type ContrastKind = (typeof CONTRAST_KIND)[keyof typeof CONTRAST_KIND];

/** WCAG 1.4.3 (text, AA) and 1.4.11 (non-text: control boundaries, focus indicators). */
export const MINIMUM_RATIO = { text: 4.5, 'non-text': 3 } as const satisfies Record<
  ContrastKind,
  number
>;

export interface ContrastRequirement {
  readonly foreground: TokenName;
  readonly background: TokenName;
  readonly kind: ContrastKind;
  /** Opacity the foreground is painted at, when a component uses e.g. `ring/50`. Default 1. */
  readonly foregroundAlpha?: number;
  /** Why this pair exists, e.g. 'body text', 'text input boundary (1.4.11)'. */
  readonly reason: string;
}

const text = (
  foreground: TokenName,
  background: TokenName,
  reason: string,
): ContrastRequirement => ({
  foreground,
  background,
  kind: CONTRAST_KIND.text,
  reason,
});

const nonText = (
  foreground: TokenName,
  background: TokenName,
  reason: string,
): ContrastRequirement => ({ foreground, background, kind: CONTRAST_KIND.nonText, reason });

/**
 * Links are always underlined (global.css), so a link needs only 4.5:1 against its background;
 * WCAG 1.4.1's 3:1 link-to-text requirement does not apply. `border` is decorative (dividers) and
 * deliberately absent: using it for a control boundary is a review finding.
 */
export const CONTRAST_REQUIREMENTS: readonly ContrastRequirement[] = [
  text('foreground', 'background', 'body text'),
  text('card-foreground', 'card', 'text on cards'),
  text('popover-foreground', 'popover', 'text in popovers'),
  text('primary-foreground', 'primary', 'primary button label'),
  text('secondary-foreground', 'secondary', 'secondary button label'),
  text('muted-foreground', 'muted', 'secondary text on muted panels'),
  text('muted-foreground', 'background', 'secondary text (captions, hints)'),
  text('accent-foreground', 'accent', 'text on hovered or selected items'),
  text('destructive-foreground', 'destructive', 'destructive button label'),
  text('destructive', 'background', 'error text'),
  text('link', 'background', 'links'),
  text('link', 'card', 'links on cards'),
  nonText('input', 'background', 'text input boundary (1.4.11)'),
  nonText('input', 'card', 'text input boundary on cards (1.4.11)'),
  nonText('ring', 'background', 'focus indicator (1.4.11, 2.4.13)'),
  nonText('ring', 'card', 'focus indicator on cards (1.4.11, 2.4.13)'),
  nonText('primary', 'background', 'primary button fill as its own boundary (1.4.11)'),
];

export interface ContrastResult extends ContrastRequirement {
  readonly mode: ColourMode;
  readonly ratio: number;
  readonly minimumRatio: number;
  readonly passes: boolean;
}

/** Every requirement in both modes, light first. Pure. */
export function evaluateContrast(
  light: TokenSet,
  dark: TokenSet,
  requirements: readonly ContrastRequirement[] = CONTRAST_REQUIREMENTS,
): readonly ContrastResult[] {
  const tokensByMode: Readonly<Record<ColourMode, TokenSet>> = { light, dark };
  return COLOUR_MODES.flatMap((mode) =>
    requirements.map((requirement): ContrastResult => {
      const tokens = tokensByMode[mode];
      const ratio = contrastRatio(
        tokens[requirement.foreground],
        tokens[requirement.background],
        requirement.foregroundAlpha,
      );
      const minimumRatio = MINIMUM_RATIO[requirement.kind];
      return { ...requirement, mode, ratio, minimumRatio, passes: ratio >= minimumRatio };
    }),
  );
}

/** One line per result, for test failure messages: 'dark link/background 3.92 < 4.5 (links)'. */
export function describeContrastResult(result: ContrastResult): string {
  const comparison = result.passes ? '>=' : '<';
  return `${result.mode} ${result.foreground}/${result.background} ${result.ratio.toFixed(2)} ${comparison} ${result.minimumRatio} (${result.reason})`;
}
