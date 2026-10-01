// TODO(M1-08): consolidate with common/ (M1-04's normalizePartyName).

/** Known names and abbreviations → the canonical legislators.party / vote_positions.party text. */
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
} as const;

function isKnownPartyName(value: string): value is keyof typeof PARTY_NAMES {
  return Object.hasOwn(PARTY_NAMES, value);
}

/** Known names and letters → canonical; unknown non-empty values pass through trimmed (open vocabulary); blank → null. */
export function normalizePartyName(raw: string | null | undefined): string | null {
  const trimmed = raw?.trim() ?? '';
  if (trimmed === '') {
    return null;
  }
  return isKnownPartyName(trimmed) ? PARTY_NAMES[trimmed] : trimmed;
}
