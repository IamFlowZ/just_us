import { inspect } from 'node:util';
import { describe, expect, it } from 'vitest';
import {
  GEOCODER_FIXTURE_ADDRESSES,
  NO_MATCH_FIXTURE,
  STATEHOUSE_FALLBACK_PATH_FIXTURE,
  STATEHOUSE_FIXTURE,
} from '../testing/geocoder-fixture-addresses.js';
import {
  loadRecordedGeocoderBody,
  loadRecordedLocationsBody,
  loadRecordedPointGeographiesBody,
  withExtraLayer,
  withFeatureField,
} from '../testing/geocoder-fixtures.js';
import {
  type GeocoderResponse,
  geocoderResponseSchema,
  type LocationsResponse,
  locationsResponseSchema,
  MATCHED_POINT_X_SECRET_LABEL,
  MATCHED_POINT_Y_SECRET_LABEL,
  pointGeographiesResponseSchema,
} from './geocoder-response-schema.js';

const STRIPPED_KEYS = ['input', 'coordinates', 'addressComponents', 'tigerLine'] as const;

/** Every key at any depth of a plain JSON value. */
function collectKeys(value: unknown): ReadonlyArray<string> {
  if (Array.isArray(value)) {
    return value.flatMap(collectKeys);
  }
  if (typeof value === 'object' && value !== null) {
    return Object.entries(value).flatMap(([key, child]) => [key, ...collectKeys(child)]);
  }
  return [];
}

async function parseRecorded(input: string): Promise<GeocoderResponse> {
  return geocoderResponseSchema.parse(await loadRecordedGeocoderBody(input));
}

describe('geocoderResponseSchema', () => {
  it.each(GEOCODER_FIXTURE_ADDRESSES)(
    'parses the recorded response for $label',
    async (fixture) => {
      const response = await parseRecorded(fixture.input);
      expect(response.addressMatches).toHaveLength(fixture.expected.outcome === 'resolved' ? 1 : 0);
    },
  );

  it('strips the input echo, coordinates, address components and TIGER line (AC 3)', async () => {
    const recorded = await loadRecordedGeocoderBody(STATEHOUSE_FIXTURE.input);
    // The recorded body really carries them: the test would prove nothing otherwise.
    const recordedKeys = collectKeys(recorded);
    for (const key of STRIPPED_KEYS) {
      expect(recordedKeys).toContain(key);
    }
    const recordedJson = JSON.stringify(recorded);
    expect(recordedJson).toContain('-86.161793420796');

    const response = geocoderResponseSchema.parse(recorded);
    const keys = collectKeys(JSON.parse(JSON.stringify(response)));
    for (const key of STRIPPED_KEYS) {
      expect(keys).not.toContain(key);
    }
    expect(Object.keys(response)).toEqual(['addressMatches']);
    expect(Object.keys(response.addressMatches[0] ?? {}).toSorted()).toEqual([
      'geographies',
      'matchedAddress',
    ]);
    const json = JSON.stringify(response);
    for (const fragment of ['46204', '-86.161793420796', '39.767220924862', 'WASHINGTON']) {
      expect(json).not.toContain(fragment);
    }
  });

  it('wraps the matched address in a Secret that only reveal() opens', async () => {
    const [match] = (await parseRecorded(STATEHOUSE_FIXTURE.input)).addressMatches;
    expect(match?.matchedAddress.label).toBe('matched-address');
    expect(match?.matchedAddress.reveal()).toBe('200 W WASHINGTON ST, INDIANAPOLIS, IN, 46204');
    expect(`${match?.matchedAddress}`).toBe('[redacted matched-address]');
    expect(inspect(match)).not.toContain('WASHINGTON');
  });

  it('parses the no-match body to an empty list', async () => {
    expect(await parseRecorded(NO_MATCH_FIXTURE.input)).toEqual({ addressMatches: [] });
  });

  it('tolerates unknown layers and unknown feature fields', async () => {
    const recorded = await loadRecordedGeocoderBody(STATEHOUSE_FIXTURE.input);
    const variant = withFeatureField(
      withExtraLayer(recorded, 'Unified School Districts', [
        { NAME: 'Indianapolis Public Schools' },
      ]),
      'congressional',
      'NEWFIELD',
      { nested: [1, 2, 3] },
    );
    const response = geocoderResponseSchema.parse(variant);
    expect(Object.keys(response.addressMatches[0]?.geographies ?? {})).toContain(
      'Unified School Districts',
    );
  });

  it.each([
    ['an empty object', {}, ['result']],
    [
      'addressMatches as an object',
      { result: { addressMatches: {} } },
      ['result', 'addressMatches'],
    ],
    [
      'a match without geographies',
      { result: { addressMatches: [{ matchedAddress: 'X' }] } },
      ['result', 'addressMatches', 0, 'geographies'],
    ],
    [
      'a feature that is an array',
      {
        result: {
          addressMatches: [
            { matchedAddress: 'X', geographies: { States: [['not', 'a', 'record']] } },
          ],
        },
      },
      ['result', 'addressMatches', 0, 'geographies', 'States', 0],
    ],
    [
      'a numeric matched address',
      { result: { addressMatches: [{ matchedAddress: 7, geographies: {} }] } },
      ['result', 'addressMatches', 0, 'matchedAddress'],
    ],
  ])('rejects %s at the offending path', (_title, body, path) => {
    const parsed = geocoderResponseSchema.safeParse(body);
    expect(parsed.success).toBe(false);
    if (!parsed.success) {
      expect(parsed.error.issues.map((issue) => issue.path)).toContainEqual(path);
    }
  });
});

/** The Statehouse's point in the 2020 Census address list, as recorded (design F4). */
const STATEHOUSE_2020_POINT = { x: '-86.161791915136', y: '39.767217599485' } as const;
/** Digit runs of that point, and the TIGER line id, that no parsed DTO or printout may contain. */
const STATEHOUSE_2020_POINT_FRAGMENTS = [
  '161791915136',
  '767217599485',
  '86.1617',
  '39.7672',
  '107991471',
] as const;
const DISTRICT_LAYER_KEYS = [
  '120th Congressional Districts',
  '2026 State Legislative Districts - Lower',
  '2026 State Legislative Districts - Upper',
];

async function parseRecordedStatehouseLocation(): Promise<LocationsResponse> {
  return locationsResponseSchema.parse(
    await loadRecordedLocationsBody(STATEHOUSE_FALLBACK_PATH_FIXTURE.input, 'census2020'),
  );
}

describe('locationsResponseSchema (the Census2020 address match)', () => {
  it('parses the recorded Statehouse location to one match: the 2020 normalization and its point', async () => {
    const response = await parseRecordedStatehouseLocation();
    expect(response.addressMatches).toHaveLength(1);
    const [match] = response.addressMatches;
    expect(match?.matchedAddress.reveal()).toBe(
      STATEHOUSE_FALLBACK_PATH_FIXTURE.expected.matchedAddress,
    );
    expect(match?.point.x.label).toBe(MATCHED_POINT_X_SECRET_LABEL);
    expect(match?.point.y.label).toBe(MATCHED_POINT_Y_SECRET_LABEL);
    // String() of the parsed number: the shortest round-trip form, so the URL carries the same digits.
    expect(match?.point.x.reveal()).toBe(STATEHOUSE_2020_POINT.x);
    expect(match?.point.y.reveal()).toBe(STATEHOUSE_2020_POINT.y);
  });

  it('parses the recorded 2020 no-match for the invented address to an empty list', async () => {
    expect(
      locationsResponseSchema.parse(
        await loadRecordedLocationsBody(NO_MATCH_FIXTURE.input, 'census2020'),
      ),
    ).toEqual({ addressMatches: [] });
  });

  it('strips the address echo, TIGER line and address components; no geographies anywhere (AC 1, AC 3)', async () => {
    const recorded = await loadRecordedLocationsBody(
      STATEHOUSE_FALLBACK_PATH_FIXTURE.input,
      'census2020',
    );
    // The recorded body really carries them: the test would prove nothing otherwise.
    const recordedKeys = collectKeys(recorded);
    for (const key of ['input', 'tigerLine', 'addressComponents', 'coordinates']) {
      expect(recordedKeys).toContain(key);
    }
    expect(recordedKeys).not.toContain('geographies');

    const response = locationsResponseSchema.parse(recorded);
    const keys = collectKeys(JSON.parse(JSON.stringify(response)));
    for (const key of [
      'input',
      'location',
      'tigerLine',
      'addressComponents',
      'coordinates',
      'geographies',
    ]) {
      expect(keys).not.toContain(key);
    }
    expect(Object.keys(response)).toEqual(['addressMatches']);
    expect(Object.keys(response.addressMatches[0] ?? {}).toSorted()).toEqual([
      'matchedAddress',
      'point',
    ]);
    const json = JSON.stringify(response);
    for (const fragment of ['46204', 'WASHINGTON', ...STATEHOUSE_2020_POINT_FRAGMENTS]) {
      expect(json).not.toContain(fragment);
    }
  });

  it('prints the point as two redacted labels through JSON, template literals, String() and inspect (AC 3)', async () => {
    const [match] = (await parseRecordedStatehouseLocation()).addressMatches;
    const point = match?.point;
    expect(JSON.stringify(point)).toBe(
      '{"x":"[redacted matched-point-x]","y":"[redacted matched-point-y]"}',
    );
    expect(`${point?.x}`).toBe('[redacted matched-point-x]');
    expect(String(point?.y)).toBe('[redacted matched-point-y]');
    const printouts = [
      JSON.stringify(match),
      `${point?.x} ${point?.y}`,
      String(point?.x),
      inspect(match, { depth: null }),
      inspect(point, { depth: null }),
    ];
    for (const printed of printouts) {
      for (const fragment of STATEHOUSE_2020_POINT_FRAGMENTS) {
        expect(printed).not.toContain(fragment);
      }
    }
    expect(inspect(point)).toContain('[redacted matched-point-x]');
    expect(inspect(point)).toContain('[redacted matched-point-y]');
  });

  it('freezes each match and its point', async () => {
    const [match] = (await parseRecordedStatehouseLocation()).addressMatches;
    expect(Object.isFrozen(match)).toBe(true);
    expect(Object.isFrozen(match?.point)).toBe(true);
  });

  it.each([
    ['an empty object', {}, ['result']],
    [
      'addressMatches as an object',
      { result: { addressMatches: {} } },
      ['result', 'addressMatches'],
    ],
    [
      'a match without coordinates',
      { result: { addressMatches: [{ matchedAddress: 'X' }] } },
      ['result', 'addressMatches', 0, 'coordinates'],
    ],
    [
      'a match without a string matchedAddress',
      { result: { addressMatches: [{ matchedAddress: 7, coordinates: { x: -86, y: 39 } }] } },
      ['result', 'addressMatches', 0, 'matchedAddress'],
    ],
    [
      'a non-numeric x',
      { result: { addressMatches: [{ matchedAddress: 'X', coordinates: { x: 'abc', y: 39 } }] } },
      ['result', 'addressMatches', 0, 'coordinates', 'x'],
    ],
    [
      'a longitude beyond 180',
      { result: { addressMatches: [{ matchedAddress: 'X', coordinates: { x: 200, y: 39 } }] } },
      ['result', 'addressMatches', 0, 'coordinates', 'x'],
    ],
    [
      'a latitude beyond -90',
      { result: { addressMatches: [{ matchedAddress: 'X', coordinates: { x: -86, y: -91 } }] } },
      ['result', 'addressMatches', 0, 'coordinates', 'y'],
    ],
  ])('rejects %s at the offending path', (_title, body, path) => {
    const parsed = locationsResponseSchema.safeParse(body);
    expect(parsed.success).toBe(false);
    if (!parsed.success) {
      expect(parsed.error.issues.map((issue) => issue.path)).toContainEqual(path);
    }
  });

  it('accepts the coordinate limits themselves', () => {
    const parsed = locationsResponseSchema.parse({
      result: { addressMatches: [{ matchedAddress: 'X', coordinates: { x: -180, y: 90 } }] },
    });
    expect(parsed.addressMatches[0]?.point.x.reveal()).toBe('-180');
    expect(parsed.addressMatches[0]?.point.y.reveal()).toBe('90');
  });

  it('names the bound, never the coordinate, when a point is out of range (AC 3)', () => {
    const parsed = locationsResponseSchema.safeParse({
      result: {
        addressMatches: [{ matchedAddress: 'X', coordinates: { x: -186.123456, y: 95.654321 } }],
      },
    });
    expect(parsed.success).toBe(false);
    if (!parsed.success) {
      const messages = parsed.error.issues.map((issue) => issue.message).join(' | ');
      expect(messages).toContain('180');
      expect(messages).toContain('90');
      expect(messages).not.toContain('123456');
      expect(messages).not.toContain('654321');
    }
  });
});

describe('pointGeographiesResponseSchema (Current districts at the 2020 point)', () => {
  it('parses the recorded coordinates body to exactly the three district layers', async () => {
    const response = pointGeographiesResponseSchema.parse(
      await loadRecordedPointGeographiesBody(STATEHOUSE_FALLBACK_PATH_FIXTURE.input, 'census2020'),
    );
    expect(Object.keys(response.geographies).toSorted()).toEqual(DISTRICT_LAYER_KEYS);
  });

  it('strips result.input, which echoes the point (AC 3)', async () => {
    const recorded = await loadRecordedPointGeographiesBody(
      STATEHOUSE_FALLBACK_PATH_FIXTURE.input,
      'census2020',
    );
    const recordedKeys = collectKeys(recorded);
    expect(recordedKeys).toContain('input');
    expect(recordedKeys).toContain('location');
    expect(JSON.stringify(recorded)).toContain('161791915136');

    const response = pointGeographiesResponseSchema.parse(recorded);
    expect(Object.keys(response)).toEqual(['geographies']);
    const keys = collectKeys(JSON.parse(JSON.stringify(response)));
    for (const key of ['input', 'location', 'coordinates', 'tigerLine', 'addressComponents']) {
      expect(keys).not.toContain(key);
    }
    const json = JSON.stringify(response);
    for (const fragment of ['161791915136', '767217599485']) {
      expect(json).not.toContain(fragment);
    }
  });

  it('accepts an empty geographies record: no layer at that point is data, not a contract break', () => {
    expect(pointGeographiesResponseSchema.parse({ result: { geographies: {} } })).toEqual({
      geographies: {},
    });
  });

  it.each([
    ['an empty object', {}, ['result']],
    ['a result without geographies', { result: {} }, ['result', 'geographies']],
    [
      'a layer that is not an array',
      { result: { geographies: { States: { GEOID: '18' } } } },
      ['result', 'geographies', 'States'],
    ],
    [
      'a feature that is an array',
      { result: { geographies: { States: [['not', 'a', 'record']] } } },
      ['result', 'geographies', 'States', 0],
    ],
  ])('rejects %s at the offending path', (_title, body, path) => {
    const parsed = pointGeographiesResponseSchema.safeParse(body);
    expect(parsed.success).toBe(false);
    if (!parsed.success) {
      expect(parsed.error.issues.map((issue) => issue.path)).toContainEqual(path);
    }
  });
});
