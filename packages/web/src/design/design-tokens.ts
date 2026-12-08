/**
 * The colour tokens of the site, light and dark: the single source of truth. `just web-tokens`
 * renders them into src/styles/tokens.css (render-tokens-css.ts), and contrast.test.ts proves every
 * pair in CONTRAST_REQUIREMENTS meets WCAG AA in both modes. Values start from shadcn-vue's neutral
 * palette; muted text, input borders and the focus ring are darkened (light) or lightened (dark)
 * until they pass, and `link` and `destructive-foreground` are added.
 */

/** Token names: shadcn-vue's set plus destructive-foreground and link, minus chart/sidebar tokens. */
export const TOKEN_NAMES = [
  'background',
  'foreground',
  'card',
  'card-foreground',
  'popover',
  'popover-foreground',
  'primary',
  'primary-foreground',
  'secondary',
  'secondary-foreground',
  'muted',
  'muted-foreground',
  'accent',
  'accent-foreground',
  'destructive',
  'destructive-foreground',
  'border',
  'input',
  'ring',
  'link',
] as const;

export type TokenName = (typeof TOKEN_NAMES)[number];

/** A CSS oklch() string without alpha, e.g. 'oklch(0.205 0 0)'. Every value must be inside sRGB. */
export type OklchColour = `oklch(${string})`;

export type TokenSet = Readonly<Record<TokenName, OklchColour>>;

export const COLOUR_MODES = ['light', 'dark'] as const;
export type ColourMode = (typeof COLOUR_MODES)[number];

export const LIGHT_TOKENS = {
  background: 'oklch(1 0 0)',
  foreground: 'oklch(0.145 0 0)',
  card: 'oklch(1 0 0)',
  'card-foreground': 'oklch(0.145 0 0)',
  popover: 'oklch(1 0 0)',
  'popover-foreground': 'oklch(0.145 0 0)',
  primary: 'oklch(0.205 0 0)',
  'primary-foreground': 'oklch(0.985 0 0)',
  secondary: 'oklch(0.97 0 0)',
  'secondary-foreground': 'oklch(0.205 0 0)',
  muted: 'oklch(0.97 0 0)',
  // shadcn's 0.556 is 4.6:1 on white but under 4.5:1 on muted.
  'muted-foreground': 'oklch(0.5 0 0)',
  accent: 'oklch(0.97 0 0)',
  'accent-foreground': 'oklch(0.205 0 0)',
  destructive: 'oklch(0.5 0.19 27)',
  'destructive-foreground': 'oklch(0.985 0 0)',
  // Decorative dividers only; never a control boundary (contrast-requirements.ts).
  border: 'oklch(0.922 0 0)',
  // shadcn's 0.922 is 1.3:1; a text input's boundary needs 3:1 (WCAG 1.4.11).
  input: 'oklch(0.6 0 0)',
  // The focus indicator needs 3:1 against what it sits on (WCAG 1.4.11, 2.4.13).
  ring: 'oklch(0.5 0.15 260)',
  link: 'oklch(0.48 0.17 260)',
} as const satisfies TokenSet;

export const DARK_TOKENS = {
  background: 'oklch(0.145 0 0)',
  foreground: 'oklch(0.985 0 0)',
  card: 'oklch(0.205 0 0)',
  'card-foreground': 'oklch(0.985 0 0)',
  popover: 'oklch(0.205 0 0)',
  'popover-foreground': 'oklch(0.985 0 0)',
  primary: 'oklch(0.922 0 0)',
  'primary-foreground': 'oklch(0.205 0 0)',
  secondary: 'oklch(0.269 0 0)',
  'secondary-foreground': 'oklch(0.985 0 0)',
  muted: 'oklch(0.269 0 0)',
  'muted-foreground': 'oklch(0.75 0 0)',
  accent: 'oklch(0.269 0 0)',
  'accent-foreground': 'oklch(0.985 0 0)',
  destructive: 'oklch(0.72 0.16 22)',
  'destructive-foreground': 'oklch(0.145 0 0)',
  border: 'oklch(0.3 0 0)',
  input: 'oklch(0.6 0 0)',
  ring: 'oklch(0.7 0.12 260)',
  link: 'oklch(0.8 0.1 250)',
} as const satisfies TokenSet;

/** The token sets by mode. */
export const TOKENS_BY_MODE = {
  light: LIGHT_TOKENS,
  dark: DARK_TOKENS,
} as const satisfies Readonly<Record<ColourMode, TokenSet>>;
