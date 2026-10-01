import { describe, expect, it } from 'vitest';
import { CensusGeographyContractError } from '../errors.js';
import {
  CONGRESSIONAL_LAYER_KEY_PATTERN,
  locateDistrictLayers,
  recognizeDistrictLayerKey,
  STATE_LEGISLATIVE_LAYER_KEY_PATTERN,
} from './district-layers.js';

describe('recognizeDistrictLayerKey (AC 2: any Congress number or map year)', () => {
  it.each([
    ['119th Congressional Districts', 119],
    ['120th Congressional Districts', 120],
    ['121st Congressional Districts', 121],
    ['122nd Congressional Districts', 122],
    ['123rd Congressional Districts', 123],
    ['101st Congressional Districts', 101],
    ['111th Congressional Districts', 111],
  ])('accepts %s as the congressional layer of Congress %i', (key, congressNumber) => {
    expect(recognizeDistrictLayerKey(key)).toEqual({
      seat: 'congressional',
      key,
      labelNumber: congressNumber,
    });
  });

  it.each([
    ['2024 State Legislative Districts - Upper', 'stateSenate', 2024],
    ['2026 State Legislative Districts - Upper', 'stateSenate', 2026],
    ['2028 State Legislative Districts - Upper', 'stateSenate', 2028],
    ['2024 State Legislative Districts - Lower', 'stateHouse', 2024],
    ['2026 State Legislative Districts - Lower', 'stateHouse', 2026],
    ['2028 State Legislative Districts - Lower', 'stateHouse', 2028],
  ])('accepts %s as the %s layer of map year %i', (key, seat, mapYear) => {
    expect(recognizeDistrictLayerKey(key)).toEqual({ seat, key, labelNumber: mapYear });
  });

  it.each([
    'Congressional Districts',
    '120th Congressional District',
    '120TH Congressional Districts',
    '120th Congressional Districts ',
    ' 120th Congressional Districts',
    '26 State Legislative Districts - Upper',
    '2026 State Legislative Districts - Upper (2024)',
    '2026 State Legislative Districts - upper',
    '2026 State Legislative Districts',
    'Census Tracts',
    'Unified School Districts',
    'States',
    '',
  ])('rejects %j', (key) => {
    expect(recognizeDistrictLayerKey(key)).toBeNull();
  });

  it('exposes the two patterns the card names, verbatim', () => {
    expect(CONGRESSIONAL_LAYER_KEY_PATTERN.source).toBe(
      String.raw`^(\d+)(st|nd|rd|th) Congressional Districts$`,
    );
    expect(STATE_LEGISLATIVE_LAYER_KEY_PATTERN.source).toBe(
      String.raw`^(\d{4}) State Legislative Districts - (Upper|Lower)$`,
    );
  });

  it('returns a frozen value', () => {
    expect(Object.isFrozen(recognizeDistrictLayerKey('120th Congressional Districts'))).toBe(true);
  });
});

describe('locateDistrictLayers', () => {
  it('finds each seat once and ignores every other layer', () => {
    const located = locateDistrictLayers([
      'Census Tracts',
      '2026 State Legislative Districts - Lower',
      '120th Congressional Districts',
      'Unified School Districts',
      '2026 State Legislative Districts - Upper',
    ]);
    expect(located).toEqual({
      congressional: {
        seat: 'congressional',
        key: '120th Congressional Districts',
        labelNumber: 120,
      },
      stateSenate: {
        seat: 'stateSenate',
        key: '2026 State Legislative Districts - Upper',
        labelNumber: 2026,
      },
      stateHouse: {
        seat: 'stateHouse',
        key: '2026 State Legislative Districts - Lower',
        labelNumber: 2026,
      },
    });
    expect(Object.isFrozen(located)).toBe(true);
  });

  it('leaves a seat without a layer absent', () => {
    expect(locateDistrictLayers(['120th Congressional Districts', 'Counties'])).toEqual({
      congressional: {
        seat: 'congressional',
        key: '120th Congressional Districts',
        labelNumber: 120,
      },
    });
    expect(locateDistrictLayers([])).toEqual({});
  });

  it('throws duplicate-layer when two keys match one seat (119th and 120th)', () => {
    const locate = (): unknown =>
      locateDistrictLayers(['120th Congressional Districts', '119th Congressional Districts']);
    expect(locate).toThrow(CensusGeographyContractError);
    expect(locate).toThrow(
      'Census geocoder broke the district-layer contract (duplicate-layer, congressional): layers "119th Congressional Districts" and "120th Congressional Districts" both match the congressional layer-name pattern.',
    );
  });

  it('throws duplicate-layer for two legislative layers of one chamber', () => {
    try {
      locateDistrictLayers([
        '2026 State Legislative Districts - Lower',
        '2028 State Legislative Districts - Lower',
      ]);
      expect.unreachable('locateDistrictLayers should have thrown');
    } catch (error) {
      expect(error).toBeInstanceOf(CensusGeographyContractError);
      expect(error).toMatchObject({
        violation: 'duplicate-layer',
        seat: 'stateHouse',
        detail: {
          layerKeys: [
            '2026 State Legislative Districts - Lower',
            '2028 State Legislative Districts - Lower',
          ],
        },
      });
    }
  });
});
