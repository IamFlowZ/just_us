import { buildIndianaDistrictSeedRows } from '@just-us/db';
import { describe, expect, it } from 'vitest';
import {
  formatIndianaStateDistrictCode,
  INDIANA_DISTRICT_COUNT_BY_CHAMBER,
  parseIndianaDistrictNumber,
} from './district-code.js';

describe('formatIndianaStateDistrictCode', () => {
  it('produces exactly the state district codes the seed creates, for all 150 seats', () => {
    const seededCodes = new Set(
      buildIndianaDistrictSeedRows()
        .filter((row) => row.level === 'state')
        .map((row) => row.code),
    );
    const produced = [
      ...Array.from({ length: INDIANA_DISTRICT_COUNT_BY_CHAMBER.senate }, (_, index) =>
        formatIndianaStateDistrictCode('senate', index + 1),
      ),
      ...Array.from({ length: INDIANA_DISTRICT_COUNT_BY_CHAMBER.house }, (_, index) =>
        formatIndianaStateDistrictCode('house', index + 1),
      ),
    ];
    expect(produced).toHaveLength(150);
    expect(new Set(produced)).toEqual(seededCodes);
  });

  it.each([
    ['senate', 46, 'IN-SD-46'],
    ['house', 7, 'IN-HD-07'],
    ['house', 100, 'IN-HD-100'],
    ['senate', 1, 'IN-SD-01'],
  ] as const)('%s %i → %s', (chamber, districtNumber, code) => {
    expect(formatIndianaStateDistrictCode(chamber, districtNumber)).toBe(code);
  });

  it('throws for a seat the chamber does not have', () => {
    expect(() => formatIndianaStateDistrictCode('senate', 51)).toThrow(RangeError);
    expect(() => formatIndianaStateDistrictCode('house', 0)).toThrow(RangeError);
    expect(() => formatIndianaStateDistrictCode('house', 1.5)).toThrow(RangeError);
  });
});

describe('parseIndianaDistrictNumber', () => {
  it("reads Open States' plain district strings", () => {
    expect(parseIndianaDistrictNumber('46', 'senate')).toEqual({ ok: true, value: 46 });
    expect(parseIndianaDistrictNumber('7', 'house')).toEqual({ ok: true, value: 7 });
    expect(parseIndianaDistrictNumber('100', 'house')).toEqual({ ok: true, value: 100 });
    expect(parseIndianaDistrictNumber(' 32 ', 'house')).toEqual({ ok: true, value: 32 });
  });

  it.each([
    ['0', 'house'],
    ['51', 'senate'],
    ['101', 'house'],
    ['At-Large', 'house'],
    ['', 'senate'],
    ['4a', 'senate'],
  ] as const)('rejects %j for the %s', (district, chamber) => {
    expect(parseIndianaDistrictNumber(district, chamber).ok).toBe(false);
  });
});
