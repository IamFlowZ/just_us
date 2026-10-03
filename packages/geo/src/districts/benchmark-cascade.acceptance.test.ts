/**
 * Acceptance tests for the pure half of the M1-14 cascade: which request comes next after each
 * Census answer. Derived from design §3.5 (the decision tables) and AC1: only a Current answer with
 * no match at all leads to the 2020 list, and only an answer with exactly one 2020 match leads to
 * the point request. The inputs are the real recordings, parsed by the production boundary schemas
 * (so they carry real Secrets), or pure transforms of them.
 */
import { inspect } from 'node:util';
import { beforeAll, describe, expect, it } from 'vitest';
import { GEOCODER_BENCHMARKS } from '../census/geocoder-constants.js';
import {
  type GeocoderResponse,
  geocoderResponseSchema,
  type LocationsResponse,
  locationsResponseSchema,
} from '../census/geocoder-response-schema.js';
import { CensusGeographyContractError } from '../errors.js';
import {
  type CascadeRecordings,
  loadCascadeRecordings,
  pointLeakFragments,
} from '../testing/cascade-acceptance-support.js';
import {
  type RawGeocoderBody,
  withEmptyLayer,
  withFeatures,
  withLocationMatchCount,
  withMatches,
  withoutLayer,
  withPlaceholderFeature,
  withStateFips,
} from '../testing/geocoder-fixtures.js';
import {
  CASCADE_BENCHMARKS,
  FALLBACK_BENCHMARK,
  planAfterCurrentGeocode,
  planAfterFallbackLocation,
} from './benchmark-cascade.js';

let recordings: CascadeRecordings;

beforeAll(async () => {
  recordings = await loadCascadeRecordings();
});

function parsedCurrent(body: RawGeocoderBody): GeocoderResponse {
  return geocoderResponseSchema.parse(body);
}

function parsedLocations(
  body: Parameters<typeof locationsResponseSchema.parse>[0],
): LocationsResponse {
  return locationsResponseSchema.parse(body);
}

describe('the cascade vocabulary (AC1: Census2020 is the one fallback; ACS and LUCA stay out)', () => {
  it('falls back to the 2020 Census list only, in the order current then census2020', () => {
    expect(FALLBACK_BENCHMARK).toBe('census2020');
    expect(CASCADE_BENCHMARKS).toEqual(['current', 'census2020']);
    expect(Object.isFrozen(CASCADE_BENCHMARKS)).toBe(true);
    expect(GEOCODER_BENCHMARKS).toEqual(['current', 'census2020']);
  });
});

describe('planAfterCurrentGeocode: only a Current answer with no match at all leads to the 2020 list', () => {
  it('locates the address in the 2020 list after the recorded Current no-match', () => {
    const plan = planAfterCurrentGeocode(parsedCurrent(recordings.currentNoMatch));
    expect(plan).toStrictEqual({ next: 'locate-address', benchmark: 'census2020' });
    expect(Object.isFrozen(plan)).toBe(true);
  });

  it('finishes a Current hit as resolved and tagged current, with the four codes', () => {
    const plan = planAfterCurrentGeocode(parsedCurrent(recordings.statehouseCurrent));
    expect(plan.next).toBe('finish');
    if (plan.next !== 'finish') {
      return;
    }
    expect(plan.outcome.ok).toBe(true);
    if (!plan.outcome.ok) {
      return;
    }
    expect(plan.outcome.value.benchmark).toBe('current');
    expect(plan.outcome.value.districts).toMatchObject({
      congressional: 'IN-CD-07',
      usSenate: 'IN-US-SEN',
      stateSenate: 'IN-SD-46',
      stateHouse: 'IN-HD-97',
    });
  });

  it.each([2, 3, 50])(
    'finishes %i Current matches as ambiguous: another address list would only add candidates',
    (matchCount) => {
      const matches = Array.from({ length: matchCount }, () => recordings.statehouseCurrent);
      const [first, ...rest] = matches;
      if (first === undefined) {
        throw new Error('no body');
      }
      const body = withMatches(first, ...rest);
      const plan = planAfterCurrentGeocode(parsedCurrent(body));
      expect(plan.next).toBe('finish');
      if (plan.next === 'finish') {
        expect(plan.outcome).toStrictEqual({
          ok: false,
          error: { kind: 'ambiguous', matchCount, benchmark: 'current' },
        });
      }
    },
  );

  it.each([
    [
      'outside Indiana',
      (body: RawGeocoderBody) => withStateFips(body, '39'),
      { kind: 'outside-indiana', stateFips: '39', benchmark: 'current' },
    ],
    [
      'a placeholder district',
      (body: RawGeocoderBody) => withPlaceholderFeature(body, 'stateHouse'),
      {
        kind: 'placeholder-district',
        seat: 'stateHouse',
        censusGeoid: '18ZZZ',
        benchmark: 'current',
      },
    ],
  ])('finishes a Current match %s without asking the 2020 list', (_name, derive, expectedMiss) => {
    const plan = planAfterCurrentGeocode(parsedCurrent(derive(recordings.statehouseCurrent)));
    expect(plan.next).toBe('finish');
    if (plan.next === 'finish') {
      expect(plan.outcome).toStrictEqual({ ok: false, error: expectedMiss });
    }
  });

  it.each(['congressional', 'stateSenate', 'stateHouse'] as const)(
    'finishes a Current match with a missing or empty %s layer as layer-missing',
    (seat) => {
      for (const body of [
        withoutLayer(recordings.statehouseCurrent, seat),
        withEmptyLayer(recordings.statehouseCurrent, seat),
      ]) {
        const plan = planAfterCurrentGeocode(parsedCurrent(body));
        expect(plan.next).toBe('finish');
        if (plan.next === 'finish' && !plan.outcome.ok) {
          expect(plan.outcome.error).toMatchObject({
            kind: 'layer-missing',
            seat,
            benchmark: 'current',
          });
        }
      }
    },
  );

  it('finishes a Current match whose geographies are empty as layer-missing, not as a reason to fall back', () => {
    const [match] = recordings.statehouseCurrent.result.addressMatches;
    if (match === undefined) {
      throw new Error('recording lost its match');
    }
    const body: RawGeocoderBody = {
      ...recordings.statehouseCurrent,
      result: {
        ...recordings.statehouseCurrent.result,
        addressMatches: [{ ...match, geographies: {} }],
      },
    };
    const plan = planAfterCurrentGeocode(parsedCurrent(body));
    expect(plan.next).toBe('finish');
    if (plan.next === 'finish' && !plan.outcome.ok) {
      expect(plan.outcome.error).toStrictEqual({
        kind: 'layer-missing',
        seat: 'congressional',
        presentLayerKeys: [],
        benchmark: 'current',
      });
    }
  });

  it('throws a contract violation for a contradicting Current match rather than falling back', () => {
    const body = withFeatures(recordings.statehouseCurrent, 'stateHouse', 2);
    expect(() => planAfterCurrentGeocode(parsedCurrent(body))).toThrow(
      CensusGeographyContractError,
    );
  });

  it('does not change its input', () => {
    const response = parsedCurrent(recordings.statehouseCurrent);
    const before = JSON.stringify(response);
    planAfterCurrentGeocode(response);
    expect(JSON.stringify(response)).toBe(before);
    const empty = parsedCurrent(recordings.currentNoMatch);
    planAfterCurrentGeocode(empty);
    expect(JSON.stringify(empty)).toBe('{"addressMatches":[]}');
  });
});

describe('planAfterFallbackLocation: the 2020 list decides between no-match, ambiguous and one point request', () => {
  it('finishes with no-match over both lists after the recorded 2020 no-match', () => {
    const plan = planAfterFallbackLocation(parsedLocations(recordings.fallbackNoMatch));
    expect(plan).toStrictEqual({
      next: 'finish',
      outcome: {
        ok: false,
        error: { kind: 'no-match', benchmarksTried: ['current', 'census2020'] },
      },
    });
    expect(Object.isFrozen(plan)).toBe(true);
    if (plan.next === 'finish' && !plan.outcome.ok && plan.outcome.error.kind === 'no-match') {
      expect(Object.isFrozen(plan.outcome.error)).toBe(true);
      expect(Object.isFrozen(plan.outcome.error.benchmarksTried)).toBe(true);
    }
  });

  it('asks for the Current districts at the point of the one recorded 2020 match', () => {
    const plan = planAfterFallbackLocation(parsedLocations(recordings.statehouseLocations));
    expect(plan.next).toBe('look-up-districts-at-point');
    if (plan.next !== 'look-up-districts-at-point') {
      return;
    }
    expect(plan.benchmark).toBe('census2020');
    expect(plan.location.matchedAddress.reveal()).toBe(
      '200 W WASHINGTON ST, INDIANAPOLIS, IN, 46204',
    );
    expect(plan.location.point.x.reveal()).toBe(String(recordings.statehousePoint.x));
    expect(plan.location.point.y.reveal()).toBe(String(recordings.statehousePoint.y));
    expect(Object.isFrozen(plan)).toBe(true);
  });

  it('prints neither the point nor the address when a plan is logged, stringified or inspected', () => {
    const plan = planAfterFallbackLocation(parsedLocations(recordings.statehouseLocations));
    const rendered = [
      JSON.stringify(plan),
      inspect(plan, { depth: 10 }),
      `${plan.next === 'look-up-districts-at-point' ? plan.location.point.x : ''}`,
      `${plan.next === 'look-up-districts-at-point' ? plan.location.point.y : ''}`,
    ].join('\n');
    for (const fragment of [
      ...pointLeakFragments(recordings.statehousePoint),
      'WASHINGTON',
      '46204',
    ]) {
      expect(rendered.toLowerCase()).not.toContain(fragment.toLowerCase());
    }
    expect(rendered).toContain('[redacted matched-point-x]');
    expect(rendered).toContain('[redacted matched-point-y]');
    expect(rendered).toContain('[redacted matched-address]');
  });

  it.each([2, 3, 50, 51])(
    'finishes %i 2020 matches as ambiguous with the count only: no candidate and no point survives',
    (matchCount) => {
      const body = withLocationMatchCount(recordings.statehouseLocations, matchCount);
      const plan = planAfterFallbackLocation(parsedLocations(body));
      expect(plan).toStrictEqual({
        next: 'finish',
        outcome: { ok: false, error: { kind: 'ambiguous', matchCount, benchmark: 'census2020' } },
      });
      expect(Object.keys(plan).toSorted()).toEqual(['next', 'outcome']);
    },
  );

  it('picks no point when two distinct 2020 matches exist: it never chooses one for the resident', () => {
    const [match] = recordings.statehouseLocations.result.addressMatches;
    if (match === undefined) {
      throw new Error('recording lost its match');
    }
    const body = {
      ...recordings.statehouseLocations,
      result: {
        ...recordings.statehouseLocations.result,
        addressMatches: [
          match,
          { ...match, matchedAddress: '202 W WASHINGTON ST, INDIANAPOLIS, IN, 46204' },
        ],
      },
    };
    const plan = planAfterFallbackLocation(parsedLocations(body));
    expect(plan.next).toBe('finish');
  });

  it('does not change its input', () => {
    const response = parsedLocations(recordings.statehouseLocations);
    const before = JSON.stringify(response);
    planAfterFallbackLocation(response);
    expect(JSON.stringify(response)).toBe(before);
    expect(response.addressMatches).toHaveLength(1);
  });
});
