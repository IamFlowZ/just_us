/** Natural keys of sponsorship rows within a bill. Pure. */

/** The date part of a cosponsor key while discovery has no sponsorship date for the pair. */
export const UNDATED_COSPONSORSHIP = 'undated';

/** One sponsorship to key. A sponsor's key never depends on a date. */
export type SponsorshipKeyEntry =
  | { readonly role: 'sponsor'; readonly bioguideId: string }
  | {
      readonly role: 'cosponsor';
      readonly bioguideId: string;
      /** `sponsorshipDate` ('YYYY-MM-DD'); null while `/cosponsors` has not listed the pair. */
      readonly sponsoredOn: string | null;
    };

/**
 * 'sponsor:B001299' | 'cosponsor:B001307:2026-06-30'. A cosponsor is keyed by person and
 * sponsorship date, so a withdrawn-then-rejoined cosponsor's first entry keeps its key (and row id)
 * and the rejoin gets its own. A pair discovery could not date yet is keyed ':undated' until a later
 * discovery or the hydration dates it; that one change replaces the row.
 */
export function sponsorshipSourceKey(entry: SponsorshipKeyEntry): string {
  return entry.role === 'sponsor'
    ? `sponsor:${entry.bioguideId}`
    : `cosponsor:${entry.bioguideId}:${entry.sponsoredOn ?? UNDATED_COSPONSORSHIP}`;
}

/** The bioguide id inside a sponsorship source key ('cosponsor:B001307:2025-01-05' → 'B001307'). */
export function bioguideIdOfSponsorshipKey(sourceKey: string): string | undefined {
  return sourceKey.split(':')[1];
}
