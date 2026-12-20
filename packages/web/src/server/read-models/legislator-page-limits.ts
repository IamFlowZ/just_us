/** How many items each legislator-page list carries (M2-06 Q4). */

export interface LegislatorPageLimits {
  readonly sponsorshipsPerRole: number;
  readonly recentVotes: number;
}

/** M2-06 Q4's recommendation. The page model imports this to check the reader kept its contract. */
export const LEGISLATOR_PAGE_LIMITS = {
  sponsorshipsPerRole: 10,
  recentVotes: 20,
} as const satisfies LegislatorPageLimits;

/** The largest list either limit may ask for. */
export const MAX_LEGISLATOR_PAGE_LIST_LENGTH = 50;

/** RangeError unless both limits are integers in 1..MAX_LEGISLATOR_PAGE_LIST_LENGTH (a programmer error). */
export function assertLegislatorPageLimits(limits: LegislatorPageLimits): void {
  for (const [name, value] of Object.entries(limits)) {
    if (!Number.isInteger(value) || value < 1 || value > MAX_LEGISLATOR_PAGE_LIST_LENGTH) {
      throw new RangeError(
        `Legislator page limit ${name} must be an integer from 1 to ${MAX_LEGISLATOR_PAGE_LIST_LENGTH}, got ${String(value)}`,
      );
    }
  }
}
