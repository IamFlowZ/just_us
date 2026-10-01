/** House Clerk roll-call XML URLs (the fallback transport for House votes). Pure. */

/** The Clerk's roll-call files. */
export const HOUSE_CLERK_ORIGIN = 'https://clerk.house.gov' as const;
/** Roll numbers are zero-padded to three digits: `roll007.xml`. */
const ROLL_NUMBER_DIGITS = 3;

/** https://clerk.house.gov/evs/2026/roll007.xml */
export function clerkRollCallUrl(year: number, rollCallNumber: number): URL {
  if (!Number.isSafeInteger(rollCallNumber) || rollCallNumber < 1) {
    throw new RangeError(`Roll-call numbers are positive integers, got ${rollCallNumber}`);
  }
  const padded = String(rollCallNumber).padStart(ROLL_NUMBER_DIGITS, '0');
  return new URL(`/evs/${year}/roll${padded}.xml`, HOUSE_CLERK_ORIGIN);
}

/** True for a URL on the Clerk's host (the only host `sourceDataURL` may send us to). */
export function isHouseClerkUrl(url: URL): boolean {
  return url.origin === HOUSE_CLERK_ORIGIN;
}
