import { beforeAll, describe, expect, it } from 'vitest';
import {
  geocoderResponseSchema,
  type LocationsResponse,
  locationsResponseSchema,
} from '../census/geocoder-response-schema.js';
import {
  NO_MATCH_FIXTURE,
  RESOLVED_GEOCODER_FIXTURES,
  STATEHOUSE_FALLBACK_PATH_FIXTURE,
  STATEHOUSE_FIXTURE,
  WEST_OHIO_STREET_FIXTURE,
} from '../testing/geocoder-fixture-addresses.js';
import {
  loadRecordedGeocoderBody,
  loadRecordedLocationsBody,
  type RawGeocoderBody,
  type RawLocationsBody,
  withLocationMatchCount,
  withMatches,
  withoutLayer,
  withPlaceholderFeature,
  withStateFips,
} from '../testing/geocoder-fixtures.js';
import {
  type AfterCurrentGeocode,
  CASCADE_BENCHMARKS,
  FALLBACK_BENCHMARK,
  planAfterCurrentGeocode,
  planAfterFallbackLocation,
} from './benchmark-cascade.js';
import { resolveDistricts } from './resolve-districts.js';

let statehouse: RawGeocoderBody;
let westOhio: RawGeocoderBody;
let statehouseIn2020: RawLocationsBody;
let inventedIn2020: RawLocationsBody;

beforeAll(async () => {
  statehouse = await loadRecordedGeocoderBody(STATEHOUSE_FIXTURE.input);
  westOhio = await loadRecordedGeocoderBody(WEST_OHIO_STREET_FIXTURE.input);
  statehouseIn2020 = await loadRecordedLocationsBody(
    STATEHOUSE_FALLBACK_PATH_FIXTURE.input,
    'census2020',
  );
  inventedIn2020 = await loadRecordedLocationsBody(NO_MATCH_FIXTURE.input, 'census2020');
});

function planCurrent(body: RawGeocoderBody): AfterCurrentGeocode {
  return planAfterCurrentGeocode(geocoderResponseSchema.parse(body));
}

function parseLocations(body: RawLocationsBody): LocationsResponse {
  return locationsResponseSchema.parse(body);
}

describe('the cascade constants', () => {
  it('falls back to the 2020 Census address list only', () => {
    expect(FALLBACK_BENCHMARK).toBe('census2020');
    expect(CASCADE_BENCHMARKS).toEqual(['current', 'census2020']);
    expect(Object.isFrozen(CASCADE_BENCHMARKS)).toBe(true);
  });
});

describe('planAfterCurrentGeocode (AC 1: only a Current no-match leads anywhere else)', () => {
  it('locates the address in the 2020 list after the recorded Current no-match', async () => {
    expect(planCurrent(await loadRecordedGeocoderBody(NO_MATCH_FIXTURE.input))).toEqual({
      next: 'locate-address',
      benchmark: 'census2020',
    });
  });

  it.each(RESOLVED_GEOCODER_FIXTURES)(
    'finishes $label at Current with M1-07 resolution, tagged current',
    async (fixture) => {
      const body = await loadRecordedGeocoderBody(fixture.input);
      const plan = planCurrent(body);
      const direct = resolveDistricts(geocoderResponseSchema.parse(body));
      if (plan.next !== 'finish' || !plan.outcome.ok || !direct.ok) {
        throw new Error(`expected a Current resolution for ${fixture.label}`);
      }
      // Each parse wraps the matched address in a fresh Secret, so compare what it reveals.
      const { matchedAddress, ...rest } = plan.outcome.value;
      const { matchedAddress: directMatchedAddress, ...directRest } = direct.value;
      expect(rest).toEqual(directRest);
      expect(matchedAddress.reveal()).toBe(directMatchedAddress.reveal());
      expect(plan.outcome.value.benchmark).toBe('current');
    },
  );

  it.each([
    [
      'two matches (ambiguous)',
      () => withMatches(statehouse, westOhio),
      { kind: 'ambiguous', matchCount: 2, benchmark: 'current' },
    ],
    [
      'fifty matches (ambiguous)',
      () => withMatches(statehouse, ...Array.from({ length: 49 }, () => statehouse)),
      { kind: 'ambiguous', matchCount: 50, benchmark: 'current' },
    ],
    [
      'an Ohio match',
      () => withStateFips(statehouse, '39'),
      { kind: 'outside-indiana', stateFips: '39', benchmark: 'current' },
    ],
    [
      'an 18ZZZ placeholder',
      () => withPlaceholderFeature(statehouse, 'stateHouse'),
      {
        kind: 'placeholder-district',
        seat: 'stateHouse',
        censusGeoid: '18ZZZ',
        benchmark: 'current',
      },
    ],
    [
      'a missing layer',
      () => withoutLayer(statehouse, 'stateSenate'),
      { kind: 'layer-missing', seat: 'stateSenate', benchmark: 'current' },
    ],
  ] as const)('finishes on %s without any fallback', (_title, variant, miss) => {
    const plan = planCurrent(variant());
    expect(plan).toMatchObject({ next: 'finish', outcome: { ok: false, error: miss } });
  });
});

describe('planAfterFallbackLocation', () => {
  it('finishes with no-match over both lists after the recorded 2020 no-match', () => {
    const plan = planAfterFallbackLocation(parseLocations(inventedIn2020));
    expect(plan).toEqual({
      next: 'finish',
      outcome: {
        ok: false,
        error: { kind: 'no-match', benchmarksTried: ['current', 'census2020'] },
      },
    });
    if (plan.next === 'finish' && !plan.outcome.ok && plan.outcome.error.kind === 'no-match') {
      expect(plan.outcome.error.benchmarksTried).toBe(CASCADE_BENCHMARKS);
      expect(Object.isFrozen(plan.outcome.error.benchmarksTried)).toBe(true);
    }
  });

  it('looks up the districts at the point of the one recorded 2020 match', () => {
    const plan = planAfterFallbackLocation(parseLocations(statehouseIn2020));
    expect(plan.next).toBe('look-up-districts-at-point');
    if (plan.next !== 'look-up-districts-at-point') {
      return;
    }
    expect(plan.benchmark).toBe('census2020');
    expect(plan.location.matchedAddress.reveal()).toBe(
      STATEHOUSE_FALLBACK_PATH_FIXTURE.expected.matchedAddress,
    );
    // The point strings the coordinates URL carries (design F4).
    expect(plan.location.point.x.reveal()).toBe('-86.161791915136');
    expect(plan.location.point.y.reveal()).toBe('39.767217599485');
  });

  it.each([2, 50])(
    'finishes ambiguous in the 2020 list for %i matches, dropping the candidates and their points',
    (count) => {
      const plan = planAfterFallbackLocation(
        parseLocations(withLocationMatchCount(statehouseIn2020, count)),
      );
      expect(plan).toEqual({
        next: 'finish',
        outcome: {
          ok: false,
          error: { kind: 'ambiguous', matchCount: count, benchmark: 'census2020' },
        },
      });
      const serialized = JSON.stringify(plan);
      for (const fragment of ['WASHINGTON', '46204', '161791915136', '767217599485']) {
        expect(serialized).not.toContain(fragment);
      }
    },
  );

  it('returns frozen plans', () => {
    expect(Object.isFrozen(planAfterFallbackLocation(parseLocations(statehouseIn2020)))).toBe(true);
    expect(Object.isFrozen(planAfterFallbackLocation(parseLocations(inventedIn2020)))).toBe(true);
    expect(Object.isFrozen(planCurrent(statehouse))).toBe(true);
  });
});
