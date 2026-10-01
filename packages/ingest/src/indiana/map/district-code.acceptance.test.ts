/**
 * Acceptance tests for AC2 (card M1-06): "district string like `46` maps to `IN-SD-46`" — the
 * senate/house district-code mapping the person mapper and the seed rows must agree on.
 */
import { describe, expect, it } from 'vitest';
import {
  formatIndianaStateDistrictCode,
  INDIANA_DISTRICT_COUNT_BY_CHAMBER,
  parseIndianaDistrictNumber,
} from './district-code.js';

describe('formatIndianaStateDistrictCode / parseIndianaDistrictNumber (AC2)', () => {
  it('maps a senate district number to IN-SD-NN', () => {
    expect(formatIndianaStateDistrictCode('senate', 46)).toBe('IN-SD-46');
  });

  it('maps a house district number to IN-HD-NN, zero-padded to two digits', () => {
    expect(formatIndianaStateDistrictCode('house', 7)).toBe('IN-HD-07');
  });

  it('does not truncate a three-digit house district', () => {
    expect(formatIndianaStateDistrictCode('house', 100)).toBe('IN-HD-100');
  });

  it('parses "46" for the senate within range', () => {
    const result = parseIndianaDistrictNumber('46', 'senate');
    expect(result).toStrictEqual({ ok: true, value: 46 });
  });

  it('parses "7" for the house within range', () => {
    const result = parseIndianaDistrictNumber('7', 'house');
    expect(result).toStrictEqual({ ok: true, value: 7 });
  });

  it('trims surrounding whitespace before parsing', () => {
    const result = parseIndianaDistrictNumber(' 46 ', 'senate');
    expect(result).toStrictEqual({ ok: true, value: 46 });
  });

  it('rejects district 0 for both chambers', () => {
    expect(parseIndianaDistrictNumber('0', 'senate').ok).toBe(false);
    expect(parseIndianaDistrictNumber('0', 'house').ok).toBe(false);
  });

  it('rejects senate district 51 (only 50 senate seats)', () => {
    const result = parseIndianaDistrictNumber('51', 'senate');
    expect(result.ok).toBe(false);
  });

  it('rejects house district 101 (only 100 house seats)', () => {
    const result = parseIndianaDistrictNumber('101', 'house');
    expect(result.ok).toBe(false);
  });

  it('rejects a non-numeric district string like "At-Large"', () => {
    const result = parseIndianaDistrictNumber('At-Large', 'house');
    expect(result.ok).toBe(false);
  });

  it('rejects an empty district string', () => {
    const result = parseIndianaDistrictNumber('', 'senate');
    expect(result.ok).toBe(false);
  });

  it('covers every seat 1..50 (senate) and 1..100 (house) round-trip', () => {
    for (let n = 1; n <= INDIANA_DISTRICT_COUNT_BY_CHAMBER.senate; n += 1) {
      const parsed = parseIndianaDistrictNumber(String(n), 'senate');
      expect(parsed.ok).toBe(true);
      if (parsed.ok) {
        expect(formatIndianaStateDistrictCode('senate', parsed.value)).toBe(
          `IN-SD-${String(n).padStart(2, '0')}`,
        );
      }
    }
    for (let n = 1; n <= INDIANA_DISTRICT_COUNT_BY_CHAMBER.house; n += 1) {
      const parsed = parseIndianaDistrictNumber(String(n), 'house');
      expect(parsed.ok).toBe(true);
      if (parsed.ok) {
        expect(formatIndianaStateDistrictCode('house', parsed.value)).toBe(
          `IN-HD-${String(n).padStart(2, '0')}`,
        );
      }
    }
  });

  it('throws RangeError from formatIndianaStateDistrictCode for an out-of-range number', () => {
    expect(() => formatIndianaStateDistrictCode('senate', 51)).toThrow(RangeError);
    expect(() => formatIndianaStateDistrictCode('house', 0)).toThrow(RangeError);
  });
});
