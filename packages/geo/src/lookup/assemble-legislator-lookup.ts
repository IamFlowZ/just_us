/**
 * Pure: the rows from find-districts.ts and find-current-legislators.ts → one LegislatorLookup.
 * Vacancies and overlapping terms stay visible; nothing is deduplicated or trimmed.
 */
import type { Chamber, GovernmentLevel } from '@just-us/db';
import {
  DISTRICT_SEATS,
  type DistrictSeat,
  SEATS_PER_DISTRICT,
} from '../districts/district-seats.js';

/** One `districts` row, as the lookup reports it. */
export interface DistrictSummary {
  /** districts.id: what M2 writes to subscriber_districts. */
  readonly id: string;
  readonly code: string;
  /** "Indiana's 7th congressional district" */
  readonly name: string;
  readonly level: GovernmentLevel;
  readonly chamber: Chamber;
  /** Null for IN-US-SEN. */
  readonly number: number | null;
  readonly censusGeoid: string | null;
  readonly cycle: string;
}

/** The district behind each seat. */
export type DistrictsBySeat = { readonly [Seat in DistrictSeat]: DistrictSummary };

/** A legislator holding a term that covers the lookup date. */
export interface CurrentLegislator {
  readonly legislatorId: string;
  readonly slug: string;
  readonly displayName: string;
  /** terms.party ?? legislators.party */
  readonly party: string | null;
  readonly level: GovernmentLevel;
  /** terms.chamber */
  readonly chamber: Chamber;
  /** 'YYYY-MM-DD' */
  readonly termStartOn: string;
  /** Inclusive last day; null = open-ended. */
  readonly termEndOn: string | null;
}

/** One seat's district and whoever currently holds it. */
export interface DistrictRepresentation {
  readonly seat: DistrictSeat;
  readonly district: DistrictSummary;
  /** SEATS_PER_DISTRICT[seat] */
  readonly seatCount: 1 | 2;
  /**
   * Terms covering asOfDate, most recent start first, then by name. The list is never
   * deduplicated or trimmed: an empty list means a vacancy or data not yet ingested, and more than
   * seatCount means overlapping terms. Both show up as !isRosterComplete, never as a hidden fix.
   */
  readonly legislators: ReadonlyArray<CurrentLegislator>;
}

/** Exactly four districts by construction; five legislators when the roster is complete. */
export interface LegislatorLookup {
  /** The Indiana calendar date the terms were read for. */
  readonly asOfDate: string;
  readonly cycle: string;
  readonly representations: { readonly [Seat in DistrictSeat]: DistrictRepresentation };
}

function compareCodeUnits(left: string, right: string): number {
  if (left < right) {
    return -1;
  }
  return left > right ? 1 : 0;
}

/** Most recent term start first, then display name, then id: a total, locale-independent order. */
function compareCurrentLegislators(left: CurrentLegislator, right: CurrentLegislator): number {
  return (
    compareCodeUnits(right.termStartOn, left.termStartOn) ||
    compareCodeUnits(left.displayName, right.displayName) ||
    compareCodeUnits(left.legislatorId, right.legislatorId)
  );
}

/** Pure. Groups current legislators by district id into the four seats. */
export function assembleLegislatorLookup(input: {
  readonly districts: DistrictsBySeat;
  readonly legislatorsByDistrictId: ReadonlyMap<string, ReadonlyArray<CurrentLegislator>>;
  readonly asOfDate: string;
  readonly cycle: string;
}): LegislatorLookup {
  const representationOf = (seat: DistrictSeat): DistrictRepresentation => {
    const district = input.districts[seat];
    const legislators = (input.legislatorsByDistrictId.get(district.id) ?? []).toSorted(
      compareCurrentLegislators,
    );
    return Object.freeze({
      seat,
      district,
      seatCount: SEATS_PER_DISTRICT[seat],
      legislators: Object.freeze(legislators),
    });
  };
  return Object.freeze({
    asOfDate: input.asOfDate,
    cycle: input.cycle,
    representations: Object.freeze({
      congressional: representationOf('congressional'),
      usSenate: representationOf('usSenate'),
      stateSenate: representationOf('stateSenate'),
      stateHouse: representationOf('stateHouse'),
    }),
  });
}

/** In DISTRICT_SEATS order. */
export function listRepresentations(
  lookup: LegislatorLookup,
): ReadonlyArray<DistrictRepresentation> {
  return DISTRICT_SEATS.map((seat) => lookup.representations[seat]);
}

/** Every district has exactly seatCount current legislators (1 + 2 + 1 + 1 = 5). */
export function isRosterComplete(lookup: LegislatorLookup): boolean {
  return listRepresentations(lookup).every(
    (representation) => representation.legislators.length === representation.seatCount,
  );
}

/** Every current legislator across the four seats, in seat order (5 when the roster is complete). */
export function listCurrentLegislators(lookup: LegislatorLookup): ReadonlyArray<CurrentLegislator> {
  return listRepresentations(lookup).flatMap((representation) => representation.legislators);
}
