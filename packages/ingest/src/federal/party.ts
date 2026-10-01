/**
 * Party names, normalised: schema.md stores 'Republican' | 'Democratic' | 'Independent' | … as
 * open-vocabulary text. Pure.
 */

/** Known names and abbreviations → the canonical name. */
export const PARTY_NAMES = {
  R: 'Republican',
  Republican: 'Republican',
  D: 'Democratic',
  Democrat: 'Democratic',
  Democratic: 'Democratic',
  I: 'Independent',
  ID: 'Independent',
  Independent: 'Independent',
  L: 'Libertarian',
  Libertarian: 'Libertarian',
} as const satisfies Readonly<Record<string, string>>;

/** A canonical party name from {@link PARTY_NAMES}. */
export type CanonicalPartyName = (typeof PARTY_NAMES)[keyof typeof PARTY_NAMES];

function isKnownPartyName(value: string): value is keyof typeof PARTY_NAMES {
  return Object.hasOwn(PARTY_NAMES, value);
}

/**
 * Known names and abbreviations → canonical; any other non-empty value passes through trimmed
 * (open vocabulary); blank, null or undefined → null.
 */
export function normalizePartyName(raw: string | null | undefined): string | null {
  const trimmed = raw?.trim() ?? '';
  if (trimmed === '') {
    return null;
  }
  return isKnownPartyName(trimmed) ? PARTY_NAMES[trimmed] : trimmed;
}
