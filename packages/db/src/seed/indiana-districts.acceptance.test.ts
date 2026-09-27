/**
 * Independent acceptance tests for the Indiana district seed rows, derived from card M1-02's
 * spot-check list and docs/design/schema.md, not from the implementer's own
 * seed/indiana-districts.test.ts. Pure: no database involved.
 */
import { describe, expect, it } from 'vitest';
import type { DistrictInsert } from '../schema/people.js';
import { buildIndianaDistrictSeedRows } from './indiana-districts.js';

function findByCode(rows: ReadonlyArray<DistrictInsert>, code: string): DistrictInsert {
  const row = rows.find((candidate) => candidate.code === code);
  if (row === undefined) {
    throw new Error(`no seed row for code "${code}"`);
  }
  return row;
}

describe('buildIndianaDistrictSeedRows: acceptance (M1-02)', () => {
  const rows = buildIndianaDistrictSeedRows();

  it('builds exactly 160 rows: 9 CD, 1 statewide US Senate, 50 SD, 100 HD', () => {
    expect(rows).toHaveLength(160);
    const countOf = (level: string, chamber: string): number =>
      rows.filter((row) => row.level === level && row.chamber === chamber).length;
    expect(countOf('federal', 'house')).toBe(9);
    expect(countOf('federal', 'senate')).toBe(1);
    expect(countOf('state', 'senate')).toBe(50);
    expect(countOf('state', 'house')).toBe(100);
  });

  it('has no duplicate codes across the 160 rows', () => {
    expect(new Set(rows.map((row) => row.code)).size).toBe(160);
  });

  it('every row is Indiana, on the 2022 cycle', () => {
    expect(rows.every((row) => row.state === 'IN')).toBe(true);
    expect(rows.every((row) => row.cycle === '2022')).toBe(true);
  });

  it('IN-CD-07: congressional district 7', () => {
    expect(findByCode(rows, 'IN-CD-07')).toMatchObject({
      level: 'federal',
      chamber: 'house',
      number: 7,
      censusGeoid: '1807',
      name: "Indiana's 7th congressional district",
      cycle: '2022',
    });
  });

  it('IN-US-SEN: the statewide US Senate seat has a null GEOID and a null number', () => {
    expect(findByCode(rows, 'IN-US-SEN')).toMatchObject({
      level: 'federal',
      chamber: 'senate',
      number: null,
      censusGeoid: null,
      cycle: '2022',
    });
  });

  it('IN-SD-46: state senate district 46', () => {
    expect(findByCode(rows, 'IN-SD-46')).toMatchObject({
      level: 'state',
      chamber: 'senate',
      number: 46,
      censusGeoid: '18046',
      name: 'Indiana Senate District 46',
      cycle: '2022',
    });
  });

  it('IN-HD-97: state house district 97', () => {
    expect(findByCode(rows, 'IN-HD-97')).toMatchObject({
      level: 'state',
      chamber: 'house',
      number: 97,
      censusGeoid: '18097',
      name: 'Indiana House District 97',
      cycle: '2022',
    });
  });

  it('IN-HD-100: state house district 100 (three-digit number)', () => {
    expect(findByCode(rows, 'IN-HD-100')).toMatchObject({
      level: 'state',
      chamber: 'house',
      number: 100,
      censusGeoid: '18100',
      name: 'Indiana House District 100',
      cycle: '2022',
    });
  });
});
