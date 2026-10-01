import { buildIndianaDistrictSeedRows } from '@just-us/db';
import { describe, expect, it } from 'vitest';
import {
  findIndianaDistrictByGeoid,
  INDIANA_STATE_FIPS,
  listIndianaDistrictReferences,
} from './indiana-district-index.js';

describe('the Indiana district index', () => {
  it('holds 159 districts: every seeded row except the statewide US Senate row', () => {
    expect(listIndianaDistrictReferences()).toHaveLength(159);
    expect(listIndianaDistrictReferences().some((entry) => entry.code === 'IN-US-SEN')).toBe(false);
  });

  it.each([
    ['congressional', '1807', 'IN-CD-07', 7],
    ['congressional', '1801', 'IN-CD-01', 1],
    ['congressional', '1809', 'IN-CD-09', 9],
    ['stateSenate', '18046', 'IN-SD-46', 46],
    ['stateSenate', '18007', 'IN-SD-07', 7],
    ['stateHouse', '18007', 'IN-HD-07', 7],
    ['stateHouse', '18097', 'IN-HD-97', 97],
    ['stateHouse', '18100', 'IN-HD-100', 100],
  ] as const)('maps (%s, %s) to %s', (seat, geoid, code, number) => {
    expect(findIndianaDistrictByGeoid(seat, geoid)).toEqual({ code, censusGeoid: geoid, number });
  });

  it.each([
    ['congressional', '1810'],
    ['congressional', '18046'],
    ['stateSenate', '18051'],
    ['stateSenate', '1807'],
    ['stateHouse', '18101'],
    ['stateHouse', '3907'],
    ['stateHouse', '18ZZZ'],
  ] as const)('has no district for (%s, %s)', (seat, geoid) => {
    expect(findIndianaDistrictByGeoid(seat, geoid)).toBeUndefined();
  });

  it('keeps INDIANA_STATE_FIPS in step with the seed: every seeded GEOID starts with it', () => {
    const geoids = buildIndianaDistrictSeedRows().flatMap((row) =>
      typeof row.censusGeoid === 'string' ? [row.censusGeoid] : [],
    );
    expect(geoids).toHaveLength(159);
    expect(geoids.every((geoid) => geoid.startsWith(INDIANA_STATE_FIPS))).toBe(true);
    expect(INDIANA_STATE_FIPS).toBe('18');
  });

  it('returns frozen references', () => {
    expect(Object.isFrozen(findIndianaDistrictByGeoid('stateSenate', '18046'))).toBe(true);
  });
});
