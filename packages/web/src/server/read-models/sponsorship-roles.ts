/**
 * The closed vocabulary of sponsorship roles the pages explain. Ingest stores an unrecognised Indiana
 * role as-is and reports it to QA (M13); the read model refuses it, because every role needs plain
 * language we cannot write for an unknown one.
 */
import { type StoredValueLocation, WebStoredDataInvalidError } from '../errors.js';

/** Federal 'sponsor' | 'cosponsor'; Indiana 'author' | 'coauthor' | 'sponsor' | 'cosponsor'. */
export const SPONSORSHIP_ROLES = ['sponsor', 'cosponsor', 'author', 'coauthor'] as const;
export type SponsorshipRole = (typeof SPONSORSHIP_ROLES)[number];

const SPONSORSHIP_ROLE_SET: ReadonlySet<string> = new Set(SPONSORSHIP_ROLES);

function isSponsorshipRole(stored: string): stored is SponsorshipRole {
  return SPONSORSHIP_ROLE_SET.has(stored);
}

/** Narrows sponsorships.role. Any other value throws WebStoredDataInvalidError naming the row. */
export function parseSponsorshipRole(
  stored: string,
  location: StoredValueLocation,
): SponsorshipRole {
  if (!isSponsorshipRole(stored)) {
    throw new WebStoredDataInvalidError(
      location,
      `role ${JSON.stringify(stored)} is not one of ${SPONSORSHIP_ROLES.join(', ')}`,
    );
  }
  return stored;
}
