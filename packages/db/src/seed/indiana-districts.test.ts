import { describe, expect, it } from 'vitest';
import {
  buildCongressionalDistrictRow,
  buildIndianaDistrictSeedRows,
  buildStateHouseDistrictRow,
  buildStateSenateDistrictRow,
  buildUsSenateDistrictRow,
  formatOrdinal,
  INDIANA_DISTRICT_CYCLE,
  padDistrictNumber,
} from './indiana-districts.js';

describe('formatOrdinal', () => {
  it('handles the irregular English suffixes', () => {
    expect(
      [1, 2, 3, 4, 7, 9, 11, 12, 13, 21, 22, 23, 100, 101, 111, 112, 113].map(formatOrdinal),
    ).toEqual([
      '1st',
      '2nd',
      '3rd',
      '4th',
      '7th',
      '9th',
      '11th',
      '12th',
      '13th',
      '21st',
      '22nd',
      '23rd',
      '100th',
      '101st',
      '111th',
      '112th',
      '113th',
    ]);
  });

  it('rejects negative or fractional input', () => {
    expect(() => formatOrdinal(-1)).toThrow(RangeError);
    expect(() => formatOrdinal(1.5)).toThrow(RangeError);
  });
});

describe('padDistrictNumber', () => {
  it('pads to the minimum width without truncating', () => {
    expect(padDistrictNumber(7, 2)).toBe('07');
    expect(padDistrictNumber(100, 2)).toBe('100');
    expect(padDistrictNumber(7, 3)).toBe('007');
  });

  it('rejects zero, negatives, and fractions', () => {
    expect(() => padDistrictNumber(0, 2)).toThrow(RangeError);
    expect(() => padDistrictNumber(-3, 2)).toThrow(RangeError);
    expect(() => padDistrictNumber(2.5, 2)).toThrow(RangeError);
  });
});

describe('district row builders', () => {
  it('builds a congressional district with a two-digit GEOID', () => {
    expect(buildCongressionalDistrictRow(7)).toEqual({
      level: 'federal',
      chamber: 'house',
      state: 'IN',
      number: 7,
      code: 'IN-CD-07',
      censusGeoid: '1807',
      name: "Indiana's 7th congressional district",
      cycle: INDIANA_DISTRICT_CYCLE,
    });
  });

  it('builds the statewide US Senate row with no number and no GEOID', () => {
    expect(buildUsSenateDistrictRow()).toMatchObject({
      level: 'federal',
      chamber: 'senate',
      state: 'IN',
      number: null,
      code: 'IN-US-SEN',
      censusGeoid: null,
    });
  });

  it('builds state districts with three-digit GEOIDs and two-digit minimum codes', () => {
    expect(buildStateSenateDistrictRow(46)).toMatchObject({
      level: 'state',
      chamber: 'senate',
      code: 'IN-SD-46',
      censusGeoid: '18046',
      name: 'Indiana Senate District 46',
    });
    expect(buildStateHouseDistrictRow(7)).toMatchObject({ code: 'IN-HD-07', censusGeoid: '18007' });
    expect(buildStateHouseDistrictRow(97)).toMatchObject({
      level: 'state',
      chamber: 'house',
      code: 'IN-HD-97',
      censusGeoid: '18097',
      name: 'Indiana House District 97',
    });
    expect(buildStateHouseDistrictRow(100)).toMatchObject({
      code: 'IN-HD-100',
      censusGeoid: '18100',
    });
  });
});

describe('buildIndianaDistrictSeedRows', () => {
  const rows = buildIndianaDistrictSeedRows();

  it('builds exactly 160 rows: 9 CD, 1 US Senate, 50 SD, 100 HD', () => {
    expect(rows).toHaveLength(160);
    const count = (level: string, chamber: string): number =>
      rows.filter((row) => row.level === level && row.chamber === chamber).length;
    expect(count('federal', 'house')).toBe(9);
    expect(count('federal', 'senate')).toBe(1);
    expect(count('state', 'senate')).toBe(50);
    expect(count('state', 'house')).toBe(100);
  });

  it('uses unique codes, and GEOIDs that are unique within each chamber', () => {
    expect(new Set(rows.map((row) => row.code)).size).toBe(160);
    // Census GEOIDs repeat across layers: SLDU 18007 (Senate District 7) and SLDL 18007
    // (House District 7) are different districts, so lookups key on (level, chamber, geoid).
    const chambers = [
      ['federal', 'house', 9],
      ['state', 'senate', 50],
      ['state', 'house', 100],
    ] as const;
    for (const [level, chamber, expectedCount] of chambers) {
      const geoids = rows
        .filter((row) => row.level === level && row.chamber === chamber)
        .map((row) => row.censusGeoid);
      expect(geoids.every((geoid) => geoid !== null)).toBe(true);
      expect(new Set(geoids).size).toBe(expectedCount);
    }
    expect(rows.filter((row) => row.censusGeoid === null)).toHaveLength(1);
  });

  it('covers the expected code ranges', () => {
    const codes = new Set(rows.map((row) => row.code));
    expect(codes.has('IN-CD-01')).toBe(true);
    expect(codes.has('IN-CD-09')).toBe(true);
    expect(codes.has('IN-CD-10')).toBe(false);
    expect(codes.has('IN-SD-01')).toBe(true);
    expect(codes.has('IN-SD-50')).toBe(true);
    expect(codes.has('IN-HD-01')).toBe(true);
    expect(codes.has('IN-HD-100')).toBe(true);
    expect(codes.has('IN-HD-101')).toBe(false);
  });

  it('puts every row in Indiana on the 2022 cycle', () => {
    expect(rows.every((row) => row.state === 'IN' && row.cycle === INDIANA_DISTRICT_CYCLE)).toBe(
      true,
    );
  });
});
