/**
 * The four representation slots every Indiana resident has, and what each must point at in the
 * `districts` table. Pure vocabulary: no I/O.
 */
import type { Chamber, GovernmentLevel } from '@just-us/db';

/** The four representation slots every Indiana resident has, in display order. */
export const DISTRICT_SEATS = ['congressional', 'usSenate', 'stateSenate', 'stateHouse'] as const;

/** One of {@link DISTRICT_SEATS}. */
export type DistrictSeat = (typeof DISTRICT_SEATS)[number];

/** The seats the Census resolves. The US Senate "district" is always the statewide row. */
export const CENSUS_DISTRICT_SEATS = [
  'congressional',
  'stateSenate',
  'stateHouse',
] as const satisfies ReadonlyArray<DistrictSeat>;

/** One of {@link CENSUS_DISTRICT_SEATS}. */
export type CensusDistrictSeat = (typeof CENSUS_DISTRICT_SEATS)[number];

/** Two senators share the statewide row; every Indiana district is single-member. */
export const SEATS_PER_DISTRICT = {
  congressional: 1,
  usSenate: 2,
  stateSenate: 1,
  stateHouse: 1,
} as const satisfies Readonly<Record<DistrictSeat, number>>;

/** The (level, chamber) of a `districts` row. */
export interface DistrictKind {
  readonly level: GovernmentLevel;
  readonly chamber: Chamber;
}

/** The (level, chamber) of the `districts` row each seat must point at. */
export const EXPECTED_DISTRICT_KIND = {
  congressional: { level: 'federal', chamber: 'house' },
  usSenate: { level: 'federal', chamber: 'senate' },
  stateSenate: { level: 'state', chamber: 'senate' },
  stateHouse: { level: 'state', chamber: 'house' },
} as const satisfies Readonly<Record<DistrictSeat, DistrictKind>>;

/** How messages name the district behind each seat ("… is a state senate district"). */
export const DISTRICT_SEAT_DESCRIPTIONS = {
  congressional: 'congressional district',
  usSenate: 'U.S. Senate (statewide) district',
  stateSenate: 'state senate district',
  stateHouse: 'state house district',
} as const satisfies Readonly<Record<DistrictSeat, string>>;

/**
 * A resident's representation as district codes ('IN-CD-07', 'IN-US-SEN', 'IN-SD-46', 'IN-HD-97'):
 * what resolution produces and what M2 passes back for stored subscribers.
 */
export type DistrictCodeSet = { readonly [Seat in DistrictSeat]: string };

/**
 * The seat whose expected kind is (level, chamber). The four kinds map one-to-one onto the four
 * seats, so every `districts` row has exactly one.
 */
export function seatForDistrictKind(kind: DistrictKind): DistrictSeat {
  const seat = DISTRICT_SEATS.find(
    (candidate) =>
      EXPECTED_DISTRICT_KIND[candidate].level === kind.level &&
      EXPECTED_DISTRICT_KIND[candidate].chamber === kind.chamber,
  );
  if (seat === undefined) {
    // Unreachable while GOVERNMENT_LEVELS × CHAMBERS has four members and each is a seat's kind.
    throw new Error(`No seat for district kind ${kind.level}/${kind.chamber}`);
  }
  return seat;
}
