/**
 * Open States district strings ('46', '7') → the district codes seeded by `@just-us/db`
 * ('IN-SD-46', 'IN-HD-07', 'IN-HD-100').
 */
import type { Chamber } from '@just-us/db';
import { err, ok, type Result } from '@just-us/shared';

/** Seats per chamber (Indiana Constitution art. 4 §2). */
export const INDIANA_DISTRICT_COUNT_BY_CHAMBER = {
  senate: 50,
  house: 100,
} as const satisfies Readonly<Record<Chamber, number>>;
const DISTRICT_CODE_PREFIX_BY_CHAMBER = {
  senate: 'IN-SD',
  house: 'IN-HD',
} as const satisfies Readonly<Record<Chamber, string>>;
/** Codes pad to at least two digits, as the seed does. */
const DISTRICT_CODE_MINIMUM_DIGITS = 2;
const DISTRICT_NUMBER_PATTERN = /^\d{1,3}$/;

/** 'IN-SD-46', 'IN-HD-07', 'IN-HD-100'. Throws RangeError for a number outside the chamber's seats. */
export function formatIndianaStateDistrictCode(chamber: Chamber, districtNumber: number): string {
  const seats = INDIANA_DISTRICT_COUNT_BY_CHAMBER[chamber];
  if (!Number.isInteger(districtNumber) || districtNumber < 1 || districtNumber > seats) {
    throw new RangeError(`No ${chamber} district ${districtNumber} in Indiana (1–${seats})`);
  }
  const padded = String(districtNumber).padStart(DISTRICT_CODE_MINIMUM_DIGITS, '0');
  return `${DISTRICT_CODE_PREFIX_BY_CHAMBER[chamber]}-${padded}`;
}

/** '46' → 46 within 1–50 (senate) / 1–100 (house); anything else → Err with the reason. */
export function parseIndianaDistrictNumber(
  district: string,
  chamber: Chamber,
): Result<number, string> {
  const trimmed = district.trim();
  if (!DISTRICT_NUMBER_PATTERN.test(trimmed)) {
    return err(`district "${district}" is not a number`);
  }
  const districtNumber = Number(trimmed);
  const seats = INDIANA_DISTRICT_COUNT_BY_CHAMBER[chamber];
  if (districtNumber < 1 || districtNumber > seats) {
    return err(`district ${districtNumber} is outside the ${chamber}'s 1–${seats}`);
  }
  return ok(districtNumber);
}
