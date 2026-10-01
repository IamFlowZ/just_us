import { CHAMBERS, GOVERNMENT_LEVELS } from '@just-us/db';
import { describe, expect, it } from 'vitest';
import {
  CENSUS_DISTRICT_SEATS,
  DISTRICT_SEATS,
  EXPECTED_DISTRICT_KIND,
  SEATS_PER_DISTRICT,
  seatForDistrictKind,
} from './district-seats.js';

describe('district seats', () => {
  it('lists the four seats in display order, three of them resolved by the Census', () => {
    expect(DISTRICT_SEATS).toEqual(['congressional', 'usSenate', 'stateSenate', 'stateHouse']);
    expect(CENSUS_DISTRICT_SEATS).toEqual(['congressional', 'stateSenate', 'stateHouse']);
  });

  it('adds up to five legislators: one House member, two senators, one of each state chamber', () => {
    const total = DISTRICT_SEATS.reduce((sum, seat) => sum + SEATS_PER_DISTRICT[seat], 0);
    expect(total).toBe(5);
  });

  it('maps every (level, chamber) to exactly one seat, and back', () => {
    const kinds = GOVERNMENT_LEVELS.flatMap((level) =>
      CHAMBERS.map((chamber) => ({ level, chamber })),
    );
    const seats = kinds.map(seatForDistrictKind);
    expect(new Set(seats).size).toBe(4);
    for (const seat of DISTRICT_SEATS) {
      expect(seatForDistrictKind(EXPECTED_DISTRICT_KIND[seat])).toBe(seat);
    }
  });
});
