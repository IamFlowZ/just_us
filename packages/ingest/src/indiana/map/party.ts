/**
 * Party names as `legislators.party` / `terms.party` store them (schema.md: 'Republican' |
 * 'Democratic' | 'Independent' | ...).
 */

const NORMALIZED_PARTY_BY_KEY: Readonly<Record<string, string>> = {
  democratic: 'Democratic',
  democrat: 'Democratic',
  republican: 'Republican',
  independent: 'Independent',
  libertarian: 'Libertarian',
};

/** A normalised party and whether it was recognised. */
export interface NormalizedParty {
  readonly party: string;
  readonly recognized: boolean;
}

/**
 * 'Democratic' | 'Democrat' → 'Democratic', 'Republican', 'Independent', 'Libertarian'
 * (case-insensitive); anything else is passed through trimmed, with `recognized` false.
 */
export function normalizePartyName(party: string): NormalizedParty {
  const trimmed = party.trim();
  const normalized = NORMALIZED_PARTY_BY_KEY[trimmed.toLowerCase()];
  return normalized === undefined
    ? { party: trimmed, recognized: false }
    : { party: normalized, recognized: true };
}
