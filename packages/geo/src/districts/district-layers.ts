/**
 * Recognizes the Census's district layer keys by pattern. The keys embed the Congress number and
 * the map year ("120th Congressional Districts", "2026 State Legislative Districts - Upper") and
 * change when the Census republishes, so no key is ever hard-coded.
 */
import { CensusGeographyContractError } from '../errors.js';
import type { CensusDistrictSeat } from './district-seats.js';

/** "120th Congressional Districts": group 1 = the Congress number. The suffix is not checked against the number. */
export const CONGRESSIONAL_LAYER_KEY_PATTERN = /^(\d+)(st|nd|rd|th) Congressional Districts$/;

/** "2026 State Legislative Districts - Upper": group 1 = map year, group 2 = chamber. */
export const STATE_LEGISLATIVE_LAYER_KEY_PATTERN =
  /^(\d{4}) State Legislative Districts - (Upper|Lower)$/;

/** A layer key recognized as one seat's district layer. */
export interface DistrictLayerKey {
  readonly seat: CensusDistrictSeat;
  /** The exact key, e.g. '120th Congressional Districts' (log-safe). */
  readonly key: string;
  /** The Congress number (120) or the map year (2026). */
  readonly labelNumber: number;
}

/** A capture group the pattern guarantees; absent only if the pattern itself was edited wrongly. */
function requireGroup(match: RegExpExecArray, index: number): string {
  const group = match[index];
  if (group === undefined) {
    throw new Error(`Layer key pattern ${match.input} lost capture group ${index}`);
  }
  return group;
}

/** Pure. Any other key ('Census Tracts', a future layer) → null, and is ignored. */
export function recognizeDistrictLayerKey(key: string): DistrictLayerKey | null {
  const congressional = CONGRESSIONAL_LAYER_KEY_PATTERN.exec(key);
  if (congressional !== null) {
    return Object.freeze({
      seat: 'congressional',
      key,
      labelNumber: Number(requireGroup(congressional, 1)),
    });
  }
  const legislative = STATE_LEGISLATIVE_LAYER_KEY_PATTERN.exec(key);
  if (legislative !== null) {
    return Object.freeze({
      seat: requireGroup(legislative, 2) === 'Upper' ? 'stateSenate' : 'stateHouse',
      key,
      labelNumber: Number(requireGroup(legislative, 1)),
    });
  }
  return null;
}

/** Each seat's layer key, where the response has one. */
export type LocatedDistrictLayers = Readonly<Partial<Record<CensusDistrictSeat, DistrictLayerKey>>>;

/**
 * Pure. Finds each seat's layer among the geographies keys. At most one key per seat: two
 * ('119th …' and '120th …') throw CensusGeographyContractError('duplicate-layer'). None → absent.
 */
export function locateDistrictLayers(keys: Iterable<string>): LocatedDistrictLayers {
  const located: Partial<Record<CensusDistrictSeat, DistrictLayerKey>> = {};
  for (const key of keys) {
    const recognized = recognizeDistrictLayerKey(key);
    if (recognized === null) {
      continue;
    }
    const earlier = located[recognized.seat];
    if (earlier !== undefined) {
      throw new CensusGeographyContractError({
        violation: 'duplicate-layer',
        seat: recognized.seat,
        detail: { layerKeys: [earlier.key, recognized.key].toSorted() },
      });
    }
    located[recognized.seat] = recognized;
  }
  return Object.freeze(located);
}
