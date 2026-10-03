/**
 * Acceptance tests for `resolveDistricts`, derived from the card's acceptance criteria and design
 * §3.5/§4.2, independent of the implementer's own resolve-districts.test.ts:
 *   AC1: the four public-building fixtures resolve to their recorded districts.
 *   AC2: layer keys are accepted regardless of number/year; a missing layer or ZZZ/18ZZ placeholder
 *        yields a typed DistrictResolutionError, never a partial result.
 *   AC3: no-match and multi-match are typed results; the matched address is returned for
 *        confirmation and is never logged or persisted (the redaction half is tested here at the
 *        Secret level; the "never logged" half is tested in command/run-lookup-command.acceptance*).
 *   Attack list: the fixed order of checks in design §4.2 -- construct responses that trip two
 *   conditions at once and assert which miss wins.
 */

import { inspect } from 'node:util';
import { INDIANA_US_SENATE_DISTRICT_CODE } from '@just-us/db';
import { describe, expect, it } from 'vitest';
import {
  type GeocoderResponse,
  geocoderResponseSchema,
} from '../census/geocoder-response-schema.js';
import { CensusGeographyContractError } from '../errors.js';
import {
  GEOCODER_FIXTURE_ADDRESSES,
  NO_MATCH_FIXTURE,
  RESOLVED_GEOCODER_FIXTURES,
} from '../testing/geocoder-fixture-addresses.js';
import {
  loadRecordedGeocoderBody,
  type RawGeocoderBody,
  withCongressionalOrdinal,
  withDuplicateCongressionalLayer,
  withEmptyLayer,
  withExtraLayer,
  withFeatureField,
  withFeatures,
  withLegislativeYear,
  withMatches,
  withoutFeatureField,
  withoutLayer,
  withPlaceholderFeature,
  withStateFips,
} from '../testing/geocoder-fixtures.js';
import type { CensusDistrictSeat } from './district-seats.js';
import { type DistrictResolution, resolveDistricts } from './resolve-districts.js';

async function responseFor(input: string): Promise<GeocoderResponse> {
  return geocoderResponseSchema.parse(await loadRecordedGeocoderBody(input));
}

function parse(body: RawGeocoderBody): GeocoderResponse {
  return geocoderResponseSchema.parse(body);
}

/** structuredClone-safe helper for removing a top-level district feature by seat, without touching testing/*.ts. */
async function statehouseBody(): Promise<RawGeocoderBody> {
  return loadRecordedGeocoderBody(GEOCODER_FIXTURE_ADDRESSES[0].input);
}

describe('resolveDistricts (AC1: the four public-building fixtures resolve to their recorded districts)', () => {
  it.each(RESOLVED_GEOCODER_FIXTURES)(
    '$label resolves to the recorded codes, GEOIDs, and map vintage',
    async (fixture) => {
      const response = await responseFor(fixture.input);
      const result = resolveDistricts(response);
      expect(result.ok).toBe(true);
      if (!result.ok) {
        return;
      }
      const { districts } = result.value;
      expect(districts.congressional).toBe(fixture.expected.codes.congressional);
      expect(districts.usSenate).toBe(INDIANA_US_SENATE_DISTRICT_CODE);
      expect(districts.usSenate).toBe(fixture.expected.codes.usSenate);
      expect(districts.stateSenate).toBe(fixture.expected.codes.stateSenate);
      expect(districts.stateHouse).toBe(fixture.expected.codes.stateHouse);
      expect(districts.censusGeoids).toEqual(fixture.expected.censusGeoids);
      expect(result.value.matchedAddress.reveal()).toBe(fixture.expected.matchedAddress);
    },
  );

  it('resolves to exactly four district codes -- CD, US Senate statewide, SD, HD -- every time (AC4 shape)', async () => {
    for (const fixture of RESOLVED_GEOCODER_FIXTURES) {
      const result = resolveDistricts(await responseFor(fixture.input));
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(Object.keys(result.value.districts).sort()).toEqual(
          [
            'censusGeoids',
            'congressional',
            'mapVintage',
            'stateHouse',
            'stateSenate',
            'usSenate',
          ].sort(),
        );
      }
    }
  });

  it('the invented no-match fixture yields a typed no-match result, not one of the four addresses', async () => {
    const result = resolveDistricts(await responseFor(NO_MATCH_FIXTURE.input));
    expect(result).toEqual({
      ok: false,
      error: { kind: 'no-match', benchmarksTried: ['current'] },
    });
  });
});

describe('resolveDistricts (AC2: layer keys accepted regardless of number/year)', () => {
  it.each([119, 121, 122, 101] as const)(
    'a %ith-Congress layer key with a matching CDSESSN still resolves',
    async (congressNumber) => {
      const base = await statehouseBody();
      const drifted = withCongressionalOrdinal(base, congressNumber, String(congressNumber));
      const result = resolveDistricts(parse(drifted));
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.value.districts.congressional).toBe('IN-CD-07');
        expect(result.value.districts.mapVintage.congressNumber).toBe(congressNumber);
      }
    },
  );

  it.each(['Upper', 'Lower'] as const)(
    'a re-mapped %s legislative year (2024, 2028) still resolves',
    async (chamber) => {
      const base = await statehouseBody();
      for (const year of [2024, 2028] as const) {
        const drifted = withLegislativeYear(base, chamber, year);
        const result = resolveDistricts(parse(drifted));
        expect(result.ok).toBe(true);
        if (result.ok) {
          const mapYear =
            chamber === 'Upper'
              ? result.value.districts.mapVintage.stateSenateMapYear
              : result.value.districts.mapVintage.stateHouseMapYear;
          expect(mapYear).toBe(year);
          // The seat still resolves to the seeded Statehouse codes regardless of the map year label.
          expect(result.value.districts.stateSenate).toBe('IN-SD-46');
          expect(result.value.districts.stateHouse).toBe('IN-HD-97');
        }
      }
    },
  );

  const SEATS: ReadonlyArray<CensusDistrictSeat> = ['congressional', 'stateSenate', 'stateHouse'];

  it.each(SEATS)(
    'a missing %s layer yields a typed layer-missing DistrictResolutionError',
    async (seat) => {
      const body = withoutLayer(await statehouseBody(), seat);
      const result = resolveDistricts(parse(body));
      expect(result).toEqual({
        ok: false,
        error: {
          kind: 'layer-missing',
          seat,
          presentLayerKeys: expect.any(Array),
          benchmark: 'current',
        },
      });
    },
  );

  it.each(SEATS)(
    'an empty %s layer (key present, no features) is treated the same as absent',
    async (seat) => {
      const body = withEmptyLayer(await statehouseBody(), seat);
      const result = resolveDistricts(parse(body));
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error).toEqual({
          kind: 'layer-missing',
          seat,
          presentLayerKeys: expect.any(Array),
          benchmark: 'current',
        });
      }
    },
  );

  it.each(SEATS)(
    'a %s ZZ/ZZZ placeholder feature yields a typed placeholder-district result',
    async (seat) => {
      const body = withPlaceholderFeature(await statehouseBody(), seat);
      const result = resolveDistricts(parse(body));
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.kind).toBe('placeholder-district');
        expect((result.error as { seat: CensusDistrictSeat }).seat).toBe(seat);
        expect((result.error as { censusGeoid: string }).censusGeoid).toMatch(/^18Z+$/);
      }
    },
  );

  it('never returns a partial result: every outcome is ok with all four codes and three GEOIDs, or err with no value', async () => {
    const base = await statehouseBody();
    const variants: RawGeocoderBody[] = [
      base,
      withoutLayer(base, 'congressional'),
      withoutLayer(base, 'stateSenate'),
      withoutLayer(base, 'stateHouse'),
      withEmptyLayer(base, 'stateHouse'),
      withPlaceholderFeature(base, 'congressional'),
      withPlaceholderFeature(base, 'stateSenate'),
      withStateFips(base, '39'),
      withCongressionalOrdinal(base, 121, '121'),
      withLegislativeYear(base, 'Upper', 2024),
    ];
    for (const variant of variants) {
      const result = resolveDistricts(parse(variant));
      if (result.ok) {
        expect(Object.keys(result.value.districts.censusGeoids).sort()).toEqual(SEATS.toSorted());
        expect(result.value.districts.congressional.length).toBeGreaterThan(0);
        expect(result.value.districts.stateSenate.length).toBeGreaterThan(0);
        expect(result.value.districts.stateHouse.length).toBeGreaterThan(0);
      } else {
        expect(result).not.toHaveProperty('value');
        expect('districts' in result.error ? undefined : true).toBe(true);
      }
    }
  });
});

describe('resolveDistricts (AC3: no-match / ambiguous are typed results; matchedAddress is confirmation-only)', () => {
  it('a 2-match response is a typed ambiguous result, and never names either candidate', async () => {
    const [statehouse, ohio] = await Promise.all([
      loadRecordedGeocoderBody(GEOCODER_FIXTURE_ADDRESSES[0].input),
      loadRecordedGeocoderBody(GEOCODER_FIXTURE_ADDRESSES[1].input),
    ]);
    const result = resolveDistricts(parse(withMatches(statehouse, ohio)));
    expect(result).toEqual({
      ok: false,
      error: { kind: 'ambiguous', matchCount: 2, benchmark: 'current' },
    });
    expect(JSON.stringify(result)).not.toMatch(/washington|ohio|46204/i);
  });

  it('a 50-match response reports the exact count, still with no candidate data', async () => {
    const statehouse = await statehouseBody();
    const fiftyMatches = Array.from({ length: 50 }, () => statehouse) as [
      RawGeocoderBody,
      ...RawGeocoderBody[],
    ];
    const result = resolveDistricts(parse(withMatches(...fiftyMatches)));
    expect(result).toEqual({
      ok: false,
      error: { kind: 'ambiguous', matchCount: 50, benchmark: 'current' },
    });
  });

  it('the matched address is redacted by every generic serialization path, and reveal() alone returns it', async () => {
    const result = resolveDistricts(await responseFor(GEOCODER_FIXTURE_ADDRESSES[0].input));
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    const { matchedAddress } = result.value;
    expect(matchedAddress.reveal()).toBe('200 W WASHINGTON ST, INDIANAPOLIS, IN, 46204');
    expect(JSON.stringify({ matchedAddress })).not.toMatch(/washington/i);
    expect(`${matchedAddress}`).not.toMatch(/washington/i);
    expect(inspect(matchedAddress)).not.toMatch(/washington/i);
    expect(JSON.stringify({ matchedAddress })).toContain('[redacted matched-address]');
    expect(`${matchedAddress}`).toBe('[redacted matched-address]');
    expect(inspect(matchedAddress)).toBe('[redacted matched-address]');
  });

  it('a full DistrictResolution never leaks the matched address through JSON.stringify or util.inspect', async () => {
    const result = resolveDistricts(await responseFor(GEOCODER_FIXTURE_ADDRESSES[0].input));
    expect(result.ok).toBe(true);
    if (result.ok) {
      const resolution: DistrictResolution = result.value;
      expect(JSON.stringify(resolution)).not.toMatch(/washington|46204/i);
      expect(inspect(resolution, { depth: null })).not.toMatch(/washington|46204/i);
    }
  });
});

describe('resolveDistricts (attack list: the fixed order of checks in design §4.2)', () => {
  it('match-count (step 1) wins over a duplicate-layer contract violation (step 2): ambiguous, never a throw', async () => {
    const withDuplicate = withDuplicateCongressionalLayer(await statehouseBody());
    const other = await statehouseBody();
    // Two matches, the FIRST of which would throw duplicate-layer if it were ever parsed.
    const body = withMatches(withDuplicate, other);
    expect(() => resolveDistricts(parse(body))).not.toThrow();
    const result = resolveDistricts(parse(body));
    expect(result).toEqual({
      ok: false,
      error: { kind: 'ambiguous', matchCount: 2, benchmark: 'current' },
    });
  });

  it('ambiguous (step 1) wins over outside-indiana (step 4): a foreign first match is still just "ambiguous"', async () => {
    const foreign = withStateFips(await statehouseBody(), '39');
    const indiana = await statehouseBody();
    const result = resolveDistricts(parse(withMatches(foreign, indiana)));
    expect(result).toEqual({
      ok: false,
      error: { kind: 'ambiguous', matchCount: 2, benchmark: 'current' },
    });
  });

  it('outside-indiana (step 4) wins over layer-missing (step 5): a foreign point missing a layer is still "outside Indiana"', async () => {
    // Every present layer is moved to Ohio (39), and the state house layer is dropped entirely.
    // If layer-missing ran first it would report stateHouse; instead outside-indiana must win.
    const body = withoutLayer(withStateFips(await statehouseBody(), '39'), 'stateHouse');
    const result = resolveDistricts(parse(body));
    expect(result).toEqual({
      ok: false,
      error: { kind: 'outside-indiana', stateFips: '39', benchmark: 'current' },
    });
  });

  it('outside-indiana (step 4) wins over placeholder-district (step 6)', async () => {
    // Placeholder first (still an Indiana GEOID prefix), then every present layer -- placeholder
    // included -- is moved to Ohio. The placeholder's own GEOID becomes "39ZZZ", which is now also
    // foreign: outside-indiana must be reported, not placeholder-district.
    const withPlaceholder = withPlaceholderFeature(await statehouseBody(), 'stateHouse');
    const body = withStateFips(withPlaceholder, '39');
    const result = resolveDistricts(parse(body));
    expect(result).toEqual({
      ok: false,
      error: { kind: 'outside-indiana', stateFips: '39', benchmark: 'current' },
    });
  });

  it('layer-missing (step 5) wins over placeholder-district (step 6)', async () => {
    const withoutStateHouse = withoutLayer(await statehouseBody(), 'stateHouse');
    const body = withPlaceholderFeature(withoutStateHouse, 'stateSenate');
    const result = resolveDistricts(parse(body));
    // stateHouse (missing) is earlier than stateSenate in CENSUS_DISTRICT_SEATS order, and
    // checkFeatureSet reports the first missing seat, so stateHouse should be named -- proving
    // layer-missing was decided (over the stateSenate placeholder) rather than placeholder-district.
    expect(result).toEqual({
      ok: false,
      error: {
        kind: 'layer-missing',
        seat: 'stateHouse',
        presentLayerKeys: expect.any(Array),
        benchmark: 'current',
      },
    });
  });

  it('feature parsing (step 3, throws) wins over layer-missing (step 5, a return) for a different seat', async () => {
    // congressional is missing entirely (would be layer-missing on its own); stateSenate's GEOID is
    // malformed (a number, not a string) and its layer IS present, so parsing throws before the
    // layer-completeness check ever runs.
    const withoutCongressional = withoutLayer(await statehouseBody(), 'congressional');
    const body = withFeatureField(withoutCongressional, 'stateSenate', 'GEOID', 12345);
    let caught: unknown;
    try {
      resolveDistricts(parse(body));
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(CensusGeographyContractError);
    expect((caught as CensusGeographyContractError).violation).toBe('malformed-feature');
    expect((caught as CensusGeographyContractError).seat).toBe('stateSenate');
  });

  it('placeholder-district (step 6) wins over a same-seat consistency throw (step 7)', async () => {
    // The placeholder feature's own BASENAME ("… not defined") would fail the numeric consistency
    // check in step 7 if it were ever reached; placeholder detection in step 6 must pre-empt it.
    const body = withPlaceholderFeature(await statehouseBody(), 'congressional');
    const result = resolveDistricts(parse(body));
    expect(result).toEqual({
      ok: false,
      error: {
        kind: 'placeholder-district',
        seat: 'congressional',
        censusGeoid: expect.stringMatching(/^18Z+$/),
        benchmark: 'current',
      },
    });
  });

  it("a congress-session-mismatch throw for one seat pre-empts ever reaching a different seat's inconsistency", async () => {
    // congressional has a real CDSESSN mismatch (throws first, seat by seat in CENSUS_DISTRICT_SEATS
    // order); stateHouse independently has a bad BASENAME, which is never reached because the
    // congressional throw happens in an earlier verifyDistrictFeature call.
    const mismatched = withCongressionalOrdinal(await statehouseBody(), 121, '120');
    const body = withFeatureField(mismatched, 'stateHouse', 'BASENAME', '999');
    let caught: unknown;
    try {
      resolveDistricts(parse(body));
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(CensusGeographyContractError);
    expect((caught as CensusGeographyContractError).violation).toBe('congress-session-mismatch');
    expect((caught as CensusGeographyContractError).seat).toBe('congressional');
  });
});

describe('resolveDistricts (adversarial geocoder responses)', () => {
  it('tolerates an unknown extra layer (e.g. from a default-layer response) without affecting the result', async () => {
    const body = withExtraLayer(await statehouseBody(), 'Unified School Districts', [
      { NAME: 'Some School District', GEOID: '1899999' },
    ]);
    const result = resolveDistricts(parse(body));
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.districts.congressional).toBe('IN-CD-07');
    }
  });

  it('tolerates an unrecognized extra field on a real district feature', async () => {
    const body = withFeatureField(await statehouseBody(), 'congressional', 'NEWFIELD', 'anything');
    const result = resolveDistricts(parse(body));
    expect(result.ok).toBe(true);
  });

  it('missing CDSESSN on the congressional feature throws congress-session-mismatch, not a silent pass', async () => {
    const body = withoutFeatureField(await statehouseBody(), 'congressional', 'CDSESSN');
    let caught: unknown;
    try {
      resolveDistricts(parse(body));
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(CensusGeographyContractError);
    expect((caught as CensusGeographyContractError).violation).toBe('congress-session-mismatch');
    // biome-ignore lint/complexity/useLiteralKeys: detail is CensusContractDetail (Record<string, ...>); noPropertyAccessFromIndexSignature requires brackets
    expect((caught as CensusGeographyContractError).detail['cdsessn']).toBeUndefined();
  });

  it('a GEOID with the wrong state FIPS is outside-indiana, never mistaken for an Indiana miss', async () => {
    const body = withStateFips(await statehouseBody(), '39');
    const result = resolveDistricts(parse(body));
    expect(result).toEqual({
      ok: false,
      error: { kind: 'outside-indiana', stateFips: '39', benchmark: 'current' },
    });
  });

  it('empty geographies (no layer keys at all) is layer-missing for the first seat in order, not a crash', () => {
    const empty = parse({
      result: { addressMatches: [{ matchedAddress: 'X', geographies: {} }] },
    });
    const result = resolveDistricts(empty);
    expect(result).toEqual({
      ok: false,
      error: {
        kind: 'layer-missing',
        seat: 'congressional',
        presentLayerKeys: [],
        benchmark: 'current',
      },
    });
  });

  it.each(['stateSenate', 'stateHouse'] as const)(
    'a non-numeric BASENAME on the %s layer (a mangled SLDU/SLDL-derived number) throws inconsistent-feature',
    async (seat) => {
      const body = withFeatureField(await statehouseBody(), seat, 'BASENAME', '46A');
      let caught: unknown;
      try {
        resolveDistricts(parse(body));
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(CensusGeographyContractError);
      expect((caught as CensusGeographyContractError).violation).toBe('inconsistent-feature');
      expect((caught as CensusGeographyContractError).seat).toBe(seat);
    },
  );

  it('more than one feature in a district layer throws multiple-features, not "pick the first"', async () => {
    const body = withFeatures(await statehouseBody(), 'stateHouse', 2);
    let caught: unknown;
    try {
      resolveDistricts(parse(body));
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(CensusGeographyContractError);
    expect((caught as CensusGeographyContractError).violation).toBe('multiple-features');
  });

  it('an Indiana-shaped GEOID with no seeded district throws unknown-district', async () => {
    // '1810' has the Indiana prefix but is not one of the nine seeded congressional districts.
    const body = withFeatureField(await statehouseBody(), 'congressional', 'GEOID', '1810');
    let caught: unknown;
    try {
      resolveDistricts(parse(body));
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(CensusGeographyContractError);
    expect((caught as CensusGeographyContractError).violation).toBe('unknown-district');
  });
});
