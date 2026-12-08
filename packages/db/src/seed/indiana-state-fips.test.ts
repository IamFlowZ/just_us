import { describe, expect, it } from 'vitest';
import { INDIANA_STATE_FIPS as EXPORTED_FROM_PACKAGE } from '../index.js';
import { buildIndianaDistrictSeedRows, INDIANA_STATE_FIPS } from './index.js';

describe('INDIANA_STATE_FIPS (M1-09 A19)', () => {
  it("is Indiana's Census state code, exported from @just-us/db", () => {
    expect(INDIANA_STATE_FIPS).toBe('18');
    expect(EXPORTED_FROM_PACKAGE).toBe(INDIANA_STATE_FIPS);
  });

  it('prefixes every seeded GEOID (the statewide US Senate row has none)', () => {
    const geoids = buildIndianaDistrictSeedRows().flatMap((row) =>
      typeof row.censusGeoid === 'string' ? [row.censusGeoid] : [],
    );
    expect(geoids).toHaveLength(159);
    expect(geoids.every((geoid) => geoid.startsWith(INDIANA_STATE_FIPS))).toBe(true);
  });
});
