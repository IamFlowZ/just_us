/**
 * (seat, Census GEOID) → the seeded district code and number. Built once, at module load, from
 * `buildIndianaDistrictSeedRows()`, so geo never re-implements the code format and produces exactly
 * the codes M1-02 seeds. Pure data: no I/O.
 */
import { buildIndianaDistrictSeedRows, type DistrictInsert } from '@just-us/db';
import {
  type CensusDistrictSeat,
  type DistrictKind,
  EXPECTED_DISTRICT_KIND,
} from './district-seats.js';

/**
 * Census state FIPS code for Indiana, the prefix of every district GEOID. The same constant exists
 * in `@just-us/db`'s seed but is not exported yet (requested from M1-02); a unit test checks every
 * seeded GEOID starts with this value, so the two cannot drift apart unnoticed.
 */
export const INDIANA_STATE_FIPS = '18';

/** What resolution needs to know about one seeded district. */
export interface IndianaDistrictReference {
  /** 'IN-SD-46' */
  readonly code: string;
  /** '18046' */
  readonly censusGeoid: string;
  /** 46 */
  readonly number: number;
}

function indexKey(kind: DistrictKind, censusGeoid: string): string {
  return `${kind.level}|${kind.chamber}|${censusGeoid}`;
}

function toIndexEntry(
  row: DistrictInsert,
): ReadonlyArray<readonly [string, IndianaDistrictReference]> {
  const { censusGeoid, number } = row;
  if (censusGeoid === null || censusGeoid === undefined) {
    // The statewide US Senate row has no GEOID; the Census never resolves it.
    return [];
  }
  if (typeof number !== 'number') {
    throw new Error(`Seeded district ${row.code} has a GEOID but no number`);
  }
  const reference: IndianaDistrictReference = Object.freeze({
    code: row.code,
    censusGeoid,
    number,
  });
  return [[indexKey(row, censusGeoid), reference]];
}

/**
 * The seat is part of the key because GEOIDs repeat across layers (SLDU 18007 is not SLDL 18007).
 * Module-private and never mutated after this line.
 */
const INDIANA_DISTRICTS_BY_KIND_AND_GEOID: ReadonlyMap<string, IndianaDistrictReference> = (() => {
  const entries = buildIndianaDistrictSeedRows().flatMap(toIndexEntry);
  const index = new Map(entries);
  if (index.size !== entries.length) {
    throw new Error('Seeded Indiana districts repeat a (level, chamber, GEOID) key');
  }
  return index;
})();

/** Every indexed district (159: the US Senate row has no GEOID), in seed order. */
export function listIndianaDistrictReferences(): ReadonlyArray<IndianaDistrictReference> {
  return [...INDIANA_DISTRICTS_BY_KIND_AND_GEOID.values()];
}

/**
 * Pure lookup keyed by the seat's EXPECTED_DISTRICT_KIND plus GEOID. Undefined when Indiana has no
 * such district in that layer ('1810', or a state senate GEOID asked for as congressional).
 */
export function findIndianaDistrictByGeoid(
  seat: CensusDistrictSeat,
  censusGeoid: string,
): IndianaDistrictReference | undefined {
  return INDIANA_DISTRICTS_BY_KIND_AND_GEOID.get(
    indexKey(EXPECTED_DISTRICT_KIND[seat], censusGeoid),
  );
}
