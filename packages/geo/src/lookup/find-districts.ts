/**
 * Reads the four `districts` rows a resident resolves to, and checks them against the request.
 * SELECT only; `districts` is reference data and has no soft-delete column.
 */
import { type DatabaseExecutor, districts } from '@just-us/db';
import { and, eq, inArray } from 'drizzle-orm';
import {
  CENSUS_DISTRICT_SEATS,
  DISTRICT_SEAT_DESCRIPTIONS,
  DISTRICT_SEATS,
  type DistrictCodeSet,
  type DistrictSeat,
  EXPECTED_DISTRICT_KIND,
  seatForDistrictKind,
} from '../districts/district-seats.js';
import type { CensusGeoidSet } from '../districts/resolve-districts.js';
import { DistrictReferenceError } from '../errors.js';
import type { DistrictSummary, DistrictsBySeat } from './assemble-legislator-lookup.js';

/** Rendering of a null census_geoid in an error message. */
const NULL_GEOID = 'null';

/**
 * One SELECT: `where cycle = $1 and code in (the four codes)`, unique on (code, cycle). Throws
 * DistrictReferenceError 'not-found' listing every missing code, or 'wrong-kind' for the first
 * seat (in DISTRICT_SEATS order) whose row has another (level, chamber).
 */
export async function findDistrictsByCodes(
  db: DatabaseExecutor,
  codes: DistrictCodeSet,
  cycle: string,
): Promise<DistrictsBySeat> {
  const requestedCodes = [...new Set(DISTRICT_SEATS.map((seat) => codes[seat]))];
  const rows = await db
    .select({
      id: districts.id,
      code: districts.code,
      name: districts.name,
      level: districts.level,
      chamber: districts.chamber,
      number: districts.number,
      censusGeoid: districts.censusGeoid,
      cycle: districts.cycle,
    })
    .from(districts)
    .where(and(eq(districts.cycle, cycle), inArray(districts.code, requestedCodes)));
  const rowsByCode = new Map(
    rows.map((row): [string, DistrictSummary] => [row.code, Object.freeze(row)]),
  );

  const missingCodes = requestedCodes.filter((code) => !rowsByCode.has(code));
  if (missingCodes.length > 0) {
    throw new DistrictReferenceError({ problem: 'not-found', codes: missingCodes, cycle });
  }

  const districtFor = (seat: DistrictSeat): DistrictSummary => {
    const row = rowsByCode.get(codes[seat]);
    if (row === undefined) {
      // Unreachable: every requested code was found above.
      throw new Error(`District ${codes[seat]} vanished between two reads of one result`);
    }
    const expected = EXPECTED_DISTRICT_KIND[seat];
    if (row.level !== expected.level || row.chamber !== expected.chamber) {
      throw new DistrictReferenceError({
        problem: 'wrong-kind',
        codes: [row.code],
        cycle,
        detail: {
          seat,
          expectedKind: DISTRICT_SEAT_DESCRIPTIONS[seat],
          actualKind: DISTRICT_SEAT_DESCRIPTIONS[seatForDistrictKind(row)],
        },
      });
    }
    return row;
  };
  return Object.freeze({
    congressional: districtFor('congressional'),
    usSenate: districtFor('usSenate'),
    stateSenate: districtFor('stateSenate'),
    stateHouse: districtFor('stateHouse'),
  });
}

/**
 * Pure. For the three Census seats, districts.census_geoid must equal the GEOID the Census
 * returned; otherwise the seed and the Census disagree, and neither is trusted silently. Throws
 * DistrictReferenceError 'geoid-mismatch' for the first disagreeing seat.
 */
export function assertCensusGeoidsMatch(
  districtsBySeat: DistrictsBySeat,
  censusGeoids: CensusGeoidSet,
): void {
  for (const seat of CENSUS_DISTRICT_SEATS) {
    const district = districtsBySeat[seat];
    if (district.censusGeoid !== censusGeoids[seat]) {
      throw new DistrictReferenceError({
        problem: 'geoid-mismatch',
        codes: [district.code],
        cycle: district.cycle,
        detail: {
          seat,
          storedCensusGeoid: district.censusGeoid ?? NULL_GEOID,
          censusGeoid: censusGeoids[seat],
        },
      });
    }
  }
}
