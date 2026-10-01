/**
 * Acceptance tests for AC2 ("Layer keys matching /^(\d+)(st|nd|rd|th) Congressional Districts$/ and
 * /^(\d{4}) State Legislative Districts - (Upper|Lower)$/ are accepted regardless of number/year").
 * Derived from the card's acceptance criteria and design §3.4, independent of the implementer's own
 * district-layers.test.ts.
 */
import { describe, expect, it } from 'vitest';
import { CensusGeographyContractError } from '../errors.js';
import {
  CONGRESSIONAL_LAYER_KEY_PATTERN,
  locateDistrictLayers,
  recognizeDistrictLayerKey,
  STATE_LEGISLATIVE_LAYER_KEY_PATTERN,
} from './district-layers.js';

describe('recognizeDistrictLayerKey (AC2: regardless of number/year)', () => {
  it.each([
    ['101st Congressional Districts', 'congressional', 101],
    ['111th Congressional Districts', 'congressional', 111],
    ['119th Congressional Districts', 'congressional', 119],
    ['120th Congressional Districts', 'congressional', 120],
    ['121st Congressional Districts', 'congressional', 121],
    ['122nd Congressional Districts', 'congressional', 122],
    ['123rd Congressional Districts', 'congressional', 123],
  ] as const)('accepts %s', (key, seat, labelNumber) => {
    expect(recognizeDistrictLayerKey(key)).toEqual({ seat, key, labelNumber });
  });

  it.each([
    ['2024 State Legislative Districts - Upper', 'stateSenate', 2024],
    ['2026 State Legislative Districts - Upper', 'stateSenate', 2026],
    ['2028 State Legislative Districts - Upper', 'stateSenate', 2028],
    ['2024 State Legislative Districts - Lower', 'stateHouse', 2024],
    ['2026 State Legislative Districts - Lower', 'stateHouse', 2026],
    ['2028 State Legislative Districts - Lower', 'stateHouse', 2028],
  ] as const)('accepts %s', (key, seat, labelNumber) => {
    expect(recognizeDistrictLayerKey(key)).toEqual({ seat, key, labelNumber });
  });

  it.each([
    'Congressional Districts',
    '120th Congressional District',
    '120TH Congressional Districts',
    '120th congressional Districts',
    '120th Congressional Districts ',
    ' 120th Congressional Districts',
    '120 Congressional Districts',
    '26 State Legislative Districts - Upper',
    '2026 State Legislative Districts - Middle',
    '2026 State Legislative Districts -Upper',
    '2026 State Legislative Districts - Upper (2024)',
    'Census Tracts',
    'Unified School Districts',
    '',
  ])('rejects %j (null: any other key is ignored, not treated as a district layer)', (key) => {
    expect(recognizeDistrictLayerKey(key)).toBeNull();
  });

  it('checks only the pattern, never the ordinal suffix against the number', () => {
    // Design §3.4: "The suffix is not checked against the number." A wrong suffix still parses.
    expect(recognizeDistrictLayerKey('120st Congressional Districts')).toEqual({
      seat: 'congressional',
      key: '120st Congressional Districts',
      labelNumber: 120,
    });
  });
});

describe('CONGRESSIONAL_LAYER_KEY_PATTERN / STATE_LEGISLATIVE_LAYER_KEY_PATTERN (exported for reuse)', () => {
  it('are anchored (no partial match inside a longer string)', () => {
    expect(CONGRESSIONAL_LAYER_KEY_PATTERN.test('foo 120th Congressional Districts bar')).toBe(
      false,
    );
    expect(
      STATE_LEGISLATIVE_LAYER_KEY_PATTERN.test('foo 2026 State Legislative Districts - Upper bar'),
    ).toBe(false);
  });
});

describe('locateDistrictLayers', () => {
  it('finds each seat exactly once and ignores unrecognized keys', () => {
    const located = locateDistrictLayers([
      '120th Congressional Districts',
      '2026 State Legislative Districts - Upper',
      '2026 State Legislative Districts - Lower',
      'Census Tracts',
      'Unified School Districts',
    ]);
    expect(located.congressional?.key).toBe('120th Congressional Districts');
    expect(located.stateSenate?.key).toBe('2026 State Legislative Districts - Upper');
    expect(located.stateHouse?.key).toBe('2026 State Legislative Districts - Lower');
  });

  it('leaves a seat absent when its layer is not present', () => {
    const located = locateDistrictLayers(['120th Congressional Districts']);
    expect(located.stateSenate).toBeUndefined();
    expect(located.stateHouse).toBeUndefined();
  });

  it('returns an empty result for no keys at all', () => {
    expect(locateDistrictLayers([])).toEqual({});
  });

  it('throws CensusGeographyContractError(duplicate-layer) when two keys match one seat (119th and 120th)', () => {
    let caught: unknown;
    try {
      locateDistrictLayers(['119th Congressional Districts', '120th Congressional Districts']);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(CensusGeographyContractError);
    const error = caught as CensusGeographyContractError;
    expect(error.violation).toBe('duplicate-layer');
    expect(error.seat).toBe('congressional');
    // Sorted, so the assertion does not depend on iteration order.
    // biome-ignore lint/complexity/useLiteralKeys: detail is CensusContractDetail (Record<string, ...>); noPropertyAccessFromIndexSignature requires brackets
    expect(error.detail['layerKeys']).toEqual([
      '119th Congressional Districts',
      '120th Congressional Districts',
    ]);
  });

  it('throws duplicate-layer for two legislative-upper keys the same way', () => {
    let caught: unknown;
    try {
      locateDistrictLayers([
        '2024 State Legislative Districts - Upper',
        '2026 State Legislative Districts - Upper',
      ]);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(CensusGeographyContractError);
    expect((caught as CensusGeographyContractError).seat).toBe('stateSenate');
  });
});
