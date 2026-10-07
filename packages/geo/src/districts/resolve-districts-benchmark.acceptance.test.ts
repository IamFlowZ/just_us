/**
 * Acceptance tests for the benchmark tag on every resolution outcome (AC2), derived from design §3.4:
 * `resolveDistricts` tags everything `current` (and a zero-match answer lists only `current`: the
 * cascade falls back before that miss can surface, but the recorder and tests call it directly);
 * `resolveDistrictsAtPoint` tags everything with the benchmark it is handed and never sees a point.
 * Inputs are the real recordings, parsed by the production boundary schemas, or pure transforms.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import {
  geocoderResponseSchema,
  type LocatedAddressMatch,
  locationsResponseSchema,
  pointGeographiesResponseSchema,
} from '../census/geocoder-response-schema.js';
import {
  type CascadeRecordings,
  loadCascadeRecordings,
  pointLeakFragments,
} from '../testing/cascade-acceptance-support.js';
import {
  type RawGeocoderBody,
  type RawPointGeographiesBody,
  withMatches,
  withoutLayer,
  withPlaceholderFeature,
  withStateFips,
} from '../testing/geocoder-fixtures.js';
import { resolveDistricts, resolveDistrictsAtPoint } from './resolve-districts.js';

let recordings: CascadeRecordings;
let located: LocatedAddressMatch;

beforeAll(async () => {
  recordings = await loadCascadeRecordings();
  const [match] = locationsResponseSchema.parse(recordings.statehouseLocations).addressMatches;
  if (match === undefined) {
    throw new Error('recording lost its match');
  }
  located = match;
});

const EXPECTED_CODES = {
  congressional: 'IN-CD-07',
  usSenate: 'IN-US-SEN',
  stateSenate: 'IN-SD-46',
  stateHouse: 'IN-HD-97',
} as const;

describe('resolveDistricts tags every outcome with the Current benchmark', () => {
  it('a zero-match answer is a no-match that lists only the current list, frozen', () => {
    const outcome = resolveDistricts(geocoderResponseSchema.parse(recordings.currentNoMatch));
    expect(outcome).toStrictEqual({
      ok: false,
      error: { kind: 'no-match', benchmarksTried: ['current'] },
    });
    if (!outcome.ok && outcome.error.kind === 'no-match') {
      expect(Object.isFrozen(outcome.error)).toBe(true);
      expect(Object.isFrozen(outcome.error.benchmarksTried)).toBe(true);
    }
  });

  it('a resolved answer carries benchmark current and exactly three keys', () => {
    const outcome = resolveDistricts(geocoderResponseSchema.parse(recordings.statehouseCurrent));
    expect(outcome.ok).toBe(true);
    if (outcome.ok) {
      expect(outcome.value.benchmark).toBe('current');
      expect(Object.keys(outcome.value).toSorted()).toEqual([
        'benchmark',
        'districts',
        'matchedAddress',
      ]);
      expect(outcome.value.districts).toMatchObject(EXPECTED_CODES);
    }
  });

  it.each([
    [
      'ambiguous',
      (body: RawGeocoderBody) => withMatches(body, body, body),
      { kind: 'ambiguous', matchCount: 3, benchmark: 'current' },
    ],
    [
      'outside-indiana',
      (body: RawGeocoderBody) => withStateFips(body, '39'),
      { kind: 'outside-indiana', stateFips: '39', benchmark: 'current' },
    ],
    [
      'placeholder-district',
      (body: RawGeocoderBody) => withPlaceholderFeature(body, 'stateSenate'),
      {
        kind: 'placeholder-district',
        seat: 'stateSenate',
        censusGeoid: '18ZZZ',
        benchmark: 'current',
      },
    ],
  ])('%s carries benchmark current and no benchmarksTried', (_name, derive, expected) => {
    const outcome = resolveDistricts(
      geocoderResponseSchema.parse(derive(recordings.statehouseCurrent)),
    );
    expect(outcome).toStrictEqual({ ok: false, error: expected });
  });

  it('layer-missing carries benchmark current and the sorted keys that were present', () => {
    const body = withoutLayer(recordings.statehouseCurrent, 'stateHouse');
    const outcome = resolveDistricts(geocoderResponseSchema.parse(body));
    expect(outcome).toStrictEqual({
      ok: false,
      error: {
        kind: 'layer-missing',
        seat: 'stateHouse',
        presentLayerKeys: Object.keys(body.result.addressMatches[0]?.geographies ?? {}).toSorted(),
        benchmark: 'current',
      },
    });
  });
});

describe('resolveDistrictsAtPoint tags every outcome with the benchmark it is given and never sees a point', () => {
  const resolveWith = (body: RawPointGeographiesBody, benchmark: 'current' | 'census2020') =>
    resolveDistrictsAtPoint(pointGeographiesResponseSchema.parse(body), {
      matchedAddress: located.matchedAddress,
      benchmark,
    });

  it('resolves the Statehouse point to 7 / 46 / 97 under the 2020 tag, with the 2020 matched address', () => {
    const outcome = resolveWith(recordings.statehousePointGeographies, 'census2020');
    expect(outcome.ok).toBe(true);
    if (outcome.ok) {
      expect(outcome.value.benchmark).toBe('census2020');
      expect(outcome.value.districts).toMatchObject({
        ...EXPECTED_CODES,
        censusGeoids: { congressional: '1807', stateSenate: '18046', stateHouse: '18097' },
        mapVintage: { congressNumber: 120, stateSenateMapYear: 2026, stateHouseMapYear: 2026 },
      });
      expect(outcome.value.matchedAddress.reveal()).toBe(
        '200 W WASHINGTON ST, INDIANAPOLIS, IN, 46204',
      );
      expect(Object.keys(outcome.value).toSorted()).toEqual([
        'benchmark',
        'districts',
        'matchedAddress',
      ]);
    }
  });

  it('follows the tag it is handed rather than assuming one', () => {
    const asCurrent = resolveWith(recordings.statehousePointGeographies, 'current');
    expect(asCurrent.ok && asCurrent.value.benchmark).toBe('current');
  });

  it.each(['current', 'census2020'] as const)('tags each district miss with %s', (benchmark) => {
    expect(
      resolveWith(withStateFips(recordings.statehousePointGeographies, '39'), benchmark),
    ).toStrictEqual({
      ok: false,
      error: { kind: 'outside-indiana', stateFips: '39', benchmark },
    });
    expect(
      resolveWith(
        withPlaceholderFeature(recordings.statehousePointGeographies, 'congressional'),
        benchmark,
      ),
    ).toStrictEqual({
      ok: false,
      error: {
        kind: 'placeholder-district',
        seat: 'congressional',
        censusGeoid: '18ZZ',
        benchmark,
      },
    });
    const withoutHouse = withoutLayer(recordings.statehousePointGeographies, 'stateHouse');
    expect(resolveWith(withoutHouse, benchmark)).toStrictEqual({
      ok: false,
      error: {
        kind: 'layer-missing',
        seat: 'stateHouse',
        presentLayerKeys: Object.keys(withoutHouse.result.geographies).toSorted(),
        benchmark,
      },
    });
  });

  it('takes the answer and the match, and no point: its result holds no digit of one', () => {
    expect(resolveDistrictsAtPoint.length).toBe(2);
    const rendered = JSON.stringify(
      resolveWith(recordings.statehousePointGeographies, 'census2020'),
    );
    for (const fragment of pointLeakFragments(recordings.statehousePoint)) {
      expect(rendered).not.toContain(fragment);
    }
  });
});
