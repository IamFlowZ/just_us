/**
 * Acceptance tests for the two Census requests M1-14 adds (`locations/onelineaddress` against the
 * 2020 list, and `geographies/coordinates` for the Current maps at a point), derived from the card's
 * AC1 and AC3 and design §3.1 to §3.3: the vocabulary and endpoint constants, the exact URLs, the
 * boundary schemas (what survives a parse, what prints), and the client calls through the real
 * `createHttpClient`. Independent of the implementer's own geocoder-client and response-schema tests:
 * the expected hrefs and constants are written out here as literals from the design.
 */
import { inspect } from 'node:util';
import {
  BODY_PREVIEW_WITHHELD,
  createHttpClient,
  createSecret,
  HttpAbortedError,
  HttpSchemaMismatchError,
  HttpStatusError,
  instantClock,
  replayFetch,
  type Secret,
} from '@just-us/shared';
import { beforeAll, describe, expect, it } from 'vitest';
import { parseAddressInput } from '../address-input.js';
import { recognizeDistrictLayerKey } from '../districts/district-layers.js';
import {
  type CascadeRecordings,
  describeThrown,
  findLeaks,
  LOCATION_REQUEST_FRAGMENTS,
  loadCascadeRecordings,
  pointLeakFragments,
  rejectionOf,
} from '../testing/cascade-acceptance-support.js';
import { respondJson, respondText, scriptedFetch } from '../testing/fake-fetch.js';
import { NO_MATCH_FIXTURE, STATEHOUSE_FIXTURE } from '../testing/geocoder-fixture-addresses.js';
import { fixtureAddressInput, GEOCODER_FIXTURE_DIRECTORY } from '../testing/geocoder-fixtures.js';
import {
  buildGeocoderUrl,
  buildLocationsUrl,
  buildPointGeographiesUrl,
  geocodeAddress,
  locateAddress,
  lookUpDistrictGeographiesAtPoint,
} from './geocoder-client.js';
import {
  CENSUS_BENCHMARK_NAMES,
  CENSUS_DISTRICT_LAYERS,
  CENSUS_DISTRICT_VINTAGE,
  CENSUS_GEOCODER_ENDPOINT,
  CENSUS_GEOCODER_FIXED_QUERY,
  CENSUS_LOCATIONS_ENDPOINT,
  CENSUS_ONELINE_ADDRESS_MAX_LENGTH,
  CENSUS_POINT_GEOGRAPHIES_ENDPOINT,
  CENSUS_RESPONSE_FORMAT,
  GEOCODER_BENCHMARKS,
  PRIMARY_GEOCODER_BENCHMARK,
} from './geocoder-constants.js';
import {
  geocoderResponseSchema,
  locationsResponseSchema,
  MATCHED_ADDRESS_SECRET_LABEL,
  MATCHED_POINT_X_SECRET_LABEL,
  MATCHED_POINT_Y_SECRET_LABEL,
  type MatchedPoint,
  pointGeographiesResponseSchema,
} from './geocoder-response-schema.js';

const FIXED_NOW = Date.parse('2026-10-03T15:00:00Z');

let recordings: CascadeRecordings;

beforeAll(async () => {
  recordings = await loadCascadeRecordings();
});

function pointOf(x: number, y: number): MatchedPoint {
  return {
    x: createSecret(MATCHED_POINT_X_SECRET_LABEL, String(x)),
    y: createSecret(MATCHED_POINT_Y_SECRET_LABEL, String(y)),
  };
}

function replayClient(): ReturnType<typeof createHttpClient> {
  return createHttpClient({
    fetch: replayFetch({ directory: GEOCODER_FIXTURE_DIRECTORY }),
    clock: instantClock(FIXED_NOW),
  });
}

/** Every key at any depth of a JSON-like value. */
function allKeys(value: unknown): ReadonlyArray<string> {
  if (Array.isArray(value)) {
    return value.flatMap(allKeys);
  }
  if (typeof value === 'object' && value !== null) {
    return Object.entries(value).flatMap(([key, child]) => [key, ...allKeys(child)]);
  }
  return [];
}

describe('the vocabulary and endpoints are exactly the design’s (§3.1)', () => {
  it('names two address lists, in cascade order: ACS and LUCA stay out on purpose', () => {
    expect([...GEOCODER_BENCHMARKS]).toEqual(['current', 'census2020']);
    expect(PRIMARY_GEOCODER_BENCHMARK).toBe('current');
  });

  it('maps them to the Census benchmark names verified on 2026-10-02', () => {
    expect({ ...CENSUS_BENCHMARK_NAMES }).toEqual({
      current: 'Public_AR_Current',
      census2020: 'Public_AR_Census2020',
    });
  });

  it('reads districts from one vintage and one layer set only', () => {
    expect(CENSUS_DISTRICT_VINTAGE).toBe('Current_Current');
    expect(CENSUS_DISTRICT_LAYERS).toBe('54,56,58');
    expect(CENSUS_RESPONSE_FORMAT).toBe('json');
  });

  it('keeps the geographies query fixed, in M1-07’s values and order, so recorded file names do not move', () => {
    expect(CENSUS_GEOCODER_FIXED_QUERY.map((pair) => [...pair])).toEqual([
      ['benchmark', 'Public_AR_Current'],
      ['vintage', 'Current_Current'],
      ['layers', '54,56,58'],
      ['format', 'json'],
    ]);
  });

  it('has three endpoints on one host: geographies and locations by address, geographies by point', () => {
    expect(CENSUS_GEOCODER_ENDPOINT).toBe(
      'https://geocoding.geo.census.gov/geocoder/geographies/onelineaddress',
    );
    expect(CENSUS_LOCATIONS_ENDPOINT).toBe(
      'https://geocoding.geo.census.gov/geocoder/locations/onelineaddress',
    );
    expect(CENSUS_POINT_GEOGRAPHIES_ENDPOINT).toBe(
      'https://geocoding.geo.census.gov/geocoder/geographies/coordinates',
    );
  });

  it('still rejects an address of more than 100 characters', () => {
    expect(CENSUS_ONELINE_ADDRESS_MAX_LENGTH).toBe(100);
  });
});

describe('the URL builders (AC1: the 2020 list gets the address alone; Current maps are read at a point)', () => {
  it('buildGeocoderUrl is unchanged: address, then benchmark, vintage, layers, format', () => {
    expect(buildGeocoderUrl(fixtureAddressInput(STATEHOUSE_FIXTURE.input)).href).toBe(
      'https://geocoding.geo.census.gov/geocoder/geographies/onelineaddress?address=200+W+Washington+St%2C+Indianapolis%2C+IN+46204&benchmark=Public_AR_Current&vintage=Current_Current&layers=54%2C56%2C58&format=json',
    );
  });

  it('buildLocationsUrl for the 2020 list is address, benchmark, format: no vintage, no layers', () => {
    expect(
      buildLocationsUrl(fixtureAddressInput(STATEHOUSE_FIXTURE.input), 'census2020').href,
    ).toBe(
      'https://geocoding.geo.census.gov/geocoder/locations/onelineaddress?address=200+W+Washington+St%2C+Indianapolis%2C+IN+46204&benchmark=Public_AR_Census2020&format=json',
    );
  });

  it('buildLocationsUrl for the current list names Public_AR_Current and still sends no vintage or layers', () => {
    expect(buildLocationsUrl(fixtureAddressInput(STATEHOUSE_FIXTURE.input), 'current').href).toBe(
      'https://geocoding.geo.census.gov/geocoder/locations/onelineaddress?address=200+W+Washington+St%2C+Indianapolis%2C+IN+46204&benchmark=Public_AR_Current&format=json',
    );
  });

  it('buildPointGeographiesUrl is x, y, then the fixed Current query', () => {
    const { x, y } = recordings.statehousePoint;
    expect(buildPointGeographiesUrl(pointOf(x, y)).href).toBe(
      `https://geocoding.geo.census.gov/geocoder/geographies/coordinates?x=${x}&y=${y}&benchmark=Public_AR_Current&vintage=Current_Current&layers=54%2C56%2C58&format=json`,
    );
  });

  it('a point request never names the 2020 benchmark or a 2020 vintage, whatever the point', () => {
    for (const [x, y] of [
      [-86.5, 39.5],
      [-180, -90],
      [180, 90],
      [0, 0],
    ] as const) {
      const url = buildPointGeographiesUrl(pointOf(x, y));
      expect(url.searchParams.get('benchmark')).toBe('Public_AR_Current');
      expect(url.searchParams.get('vintage')).toBe('Current_Current');
      expect(url.href).not.toMatch(/Census2020|Census2010|ACS|LUCA/);
    }
  });

  it.each([
    'x=1&y=2',
    '1 Main St&benchmark=Public_AR_Current&vintage=Census2020_Current&layers=1&format=html',
    '1 Main St#fragment',
    '1 Main St%26benchmark%3Dx',
    'Ñandú +plus, Indianapolis, IN 46204',
    "O'Brien; DROP TABLE, IN",
    'W Washington St & N Capitol Ave, Indianapolis, IN 46204',
    '  spaced \t out \n street ',
  ])(
    'an address with query syntax in it ("%s") stays one value on both address requests: no injected parameter, no fragment',
    (raw) => {
      const parsed = parseAddressInput(raw);
      if (!parsed.ok) {
        throw new Error('the address is valid');
      }
      const normalized = raw.replace(/\s+/g, ' ').trim();
      const locations = buildLocationsUrl(parsed.value, 'census2020');
      const geographies = buildGeocoderUrl(parsed.value);
      expect([...locations.searchParams.keys()]).toEqual(['address', 'benchmark', 'format']);
      expect([...geographies.searchParams.keys()]).toEqual([
        'address',
        'benchmark',
        'vintage',
        'layers',
        'format',
      ]);
      for (const url of [locations, geographies]) {
        expect(url.searchParams.getAll('address')).toEqual([normalized]);
        expect(url.searchParams.getAll('benchmark')).toHaveLength(1);
        expect(url.searchParams.get('format')).toBe('json');
        expect(url.hash).toBe('');
      }
      expect(locations.searchParams.get('benchmark')).toBe('Public_AR_Census2020');
    },
  );

  it('sends a 100-character address in full, and the same text on both address requests', () => {
    const hundred = `${'B'.repeat(100 - ', IN 46204'.length)}, IN 46204`;
    const parsed = parseAddressInput(hundred);
    if (!parsed.ok) {
      throw new Error('a 100-character address is valid');
    }
    expect(buildLocationsUrl(parsed.value, 'census2020').searchParams.get('address')).toBe(hundred);
    expect(buildGeocoderUrl(parsed.value).searchParams.get('address')).toBe(hundred);
  });
});

/** A small deterministic generator (an LCG), so a failure here reproduces exactly. */
function seededRandom(seed: number): () => number {
  let state = seed;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x1_0000_0000;
  };
}

describe('fuzzing the address through both address URL builders', () => {
  const ALPHABET = [
    ...'abcXYZ019 ,.#&=+?%/:;@!$*()[]{}<>|\\^~`"\'-_',
    'é',
    'ñ',
    'ü',
    '漢',
    'я',
    '😀',
    '\u00a0',
    '\u200b',
    '\u202e',
    '\t',
    '\n',
  ];

  it('keeps every address one value, never adds or drops a parameter, and sends R1 and R2 the same text', () => {
    const next = seededRandom(20261003);
    let accepted = 0;
    for (let round = 0; round < 500; round += 1) {
      const length = 1 + Math.floor(next() * 120);
      const raw = Array.from({ length }, () => ALPHABET[Math.floor(next() * ALPHABET.length)]).join(
        '',
      );
      const parsed = parseAddressInput(raw);
      if (!parsed.ok) {
        continue;
      }
      accepted += 1;
      const typed = parsed.value.reveal();
      const locations = buildLocationsUrl(parsed.value, 'census2020');
      const geographies = buildGeocoderUrl(parsed.value);
      expect([...locations.searchParams.keys()]).toEqual(['address', 'benchmark', 'format']);
      expect([...geographies.searchParams.keys()]).toEqual([
        'address',
        'benchmark',
        'vintage',
        'layers',
        'format',
      ]);
      expect(locations.searchParams.get('address')).toBe(typed);
      expect(geographies.searchParams.get('address')).toBe(typed);
      expect(locations.searchParams.get('benchmark')).toBe('Public_AR_Census2020');
      expect(locations.hash).toBe('');
      expect(locations.href).not.toMatch(/[\s"<>\\^`{|}]/);
      expect(geographies.href).not.toMatch(/[\s"<>\\^`{|}]/);
    }
    expect(accepted).toBeGreaterThan(300);
  });
});

describe('the client calls, through the real HTTP client, by the exact recorded URLs', () => {
  it('locateAddress finds the Statehouse in the 2020 list: one match, its address and its point', async () => {
    const response = await locateAddress(
      replayClient(),
      fixtureAddressInput(STATEHOUSE_FIXTURE.input),
      'census2020',
    );
    expect(response.addressMatches).toHaveLength(1);
    const [match] = response.addressMatches;
    expect(match?.matchedAddress.reveal()).toBe('200 W WASHINGTON ST, INDIANAPOLIS, IN, 46204');
    expect(match?.point.x.reveal()).toBe(String(recordings.statehousePoint.x));
    expect(match?.point.y.reveal()).toBe(String(recordings.statehousePoint.y));
  });

  it('locateAddress reports the invented address as no match: an empty list, not an error', async () => {
    const response = await locateAddress(
      replayClient(),
      fixtureAddressInput(NO_MATCH_FIXTURE.input),
      'census2020',
    );
    expect(response.addressMatches).toEqual([]);
  });

  it('lookUpDistrictGeographiesAtPoint returns exactly the three district layers for the Statehouse point', async () => {
    const response = await lookUpDistrictGeographiesAtPoint(
      replayClient(),
      pointOf(recordings.statehousePoint.x, recordings.statehousePoint.y),
    );
    const layerKeys = Object.keys(response.geographies);
    expect(layerKeys).toHaveLength(3);
    expect(layerKeys.map((key) => recognizeDistrictLayerKey(key)?.seat).toSorted()).toEqual([
      'congressional',
      'stateHouse',
      'stateSenate',
    ]);
    for (const features of Object.values(response.geographies)) {
      expect(features).toHaveLength(1);
    }
  });

  it('a point that was never recorded cannot be answered by the replay: the URL is the contract', async () => {
    const rejection = await rejectionOf(
      lookUpDistrictGeographiesAtPoint(replayClient(), pointOf(-86.5, 39.5)),
    );
    expect(rejection).toBeInstanceOf(Error);
    expect((rejection as { code?: string }).code).toBe('HTTP_FIXTURE_MISSING');
  });

  it('geocodeAddress is untouched: still exactly one request, whatever the answer', async () => {
    const scripted = scriptedFetch([respondJson(recordings.currentNoMatch)]);
    const http = createHttpClient({ fetch: scripted.fetch, clock: instantClock(FIXED_NOW) });
    const response = await geocodeAddress(http, fixtureAddressInput(STATEHOUSE_FIXTURE.input));
    expect(response.addressMatches).toEqual([]);
    expect(scripted.callCount()).toBe(1);
  });

  it('never retries a no-match from the 2020 list: one request', async () => {
    const scripted = scriptedFetch([respondJson(recordings.fallbackNoMatch)]);
    const http = createHttpClient({ fetch: scripted.fetch, clock: instantClock(FIXED_NOW) });
    await locateAddress(http, fixtureAddressInput(STATEHOUSE_FIXTURE.input), 'census2020');
    expect(scripted.callCount()).toBe(1);
  });

  it('an aborted signal sends nothing and is an HttpAbortedError, for both new calls', async () => {
    const controller = new AbortController();
    controller.abort(new Error('SIGINT'));
    const scripted = scriptedFetch([]);
    const http = createHttpClient({ fetch: scripted.fetch, clock: instantClock(FIXED_NOW) });
    const locations = await rejectionOf(
      locateAddress(http, fixtureAddressInput(STATEHOUSE_FIXTURE.input), 'census2020', {
        signal: controller.signal,
      }),
    );
    const point = await rejectionOf(
      lookUpDistrictGeographiesAtPoint(http, pointOf(-86.5, 39.5), { signal: controller.signal }),
    );
    expect(locations).toBeInstanceOf(HttpAbortedError);
    expect(point).toBeInstanceOf(HttpAbortedError);
    expect(scripted.callCount()).toBe(0);
  });

  it('a retired benchmark (HTTP 400) is an HttpStatusError that names the endpoint and withholds the body', async () => {
    const scripted = scriptedFetch([
      respondJson({ errors: ['Invalid benchmark in request'], status: '400' }, 400),
    ]);
    const http = createHttpClient({ fetch: scripted.fetch, clock: instantClock(FIXED_NOW) });
    const rejection = await rejectionOf(
      locateAddress(http, fixtureAddressInput(STATEHOUSE_FIXTURE.input), 'census2020'),
    );
    expect(rejection).toBeInstanceOf(HttpStatusError);
    const error = rejection as HttpStatusError;
    expect(error.status).toBe(400);
    expect(error.endpoint).toBe(
      'GET https://geocoding.geo.census.gov/geocoder/locations/onelineaddress',
    );
    expect(error.bodyPreview).toBe(BODY_PREVIEW_WITHHELD);
    expect(error.message).not.toContain('Invalid benchmark');
    expect(scripted.callCount()).toBe(1);
  });

  it('the same hostile body served to both new calls withholds its preview and never raises the point', async () => {
    const echo = `<html><body>${buildPointGeographiesUrl(pointOf(recordings.statehousePoint.x, recordings.statehousePoint.y)).search}</body></html>`;
    const scripted = scriptedFetch([
      respondText(echo, 200, 'text/html'),
      respondText(echo, 200, 'text/html'),
    ]);
    const http = createHttpClient({ fetch: scripted.fetch, clock: instantClock(FIXED_NOW) });
    const locations = await rejectionOf(
      locateAddress(http, fixtureAddressInput(STATEHOUSE_FIXTURE.input), 'census2020'),
    );
    const point = await rejectionOf(
      lookUpDistrictGeographiesAtPoint(
        http,
        pointOf(recordings.statehousePoint.x, recordings.statehousePoint.y),
      ),
    );
    for (const thrown of [locations, point]) {
      expect(
        findLeaks({ thrown: describeThrown(thrown) }, [
          ...pointLeakFragments(recordings.statehousePoint),
          ...LOCATION_REQUEST_FRAGMENTS,
        ]),
      ).toEqual([]);
    }
  });
});

describe('locationsResponseSchema keeps the matched address and the point, wrapped, and nothing else (AC3)', () => {
  it('parses the recorded 2020 body to a DTO with one slot per kept value and no geographies slot', () => {
    const parsed = locationsResponseSchema.parse(recordings.statehouseLocations);
    expect(Object.keys(parsed)).toEqual(['addressMatches']);
    const [match] = parsed.addressMatches;
    expect(Object.keys(match ?? {}).toSorted()).toEqual(['matchedAddress', 'point']);
    expect(Object.keys(match?.point ?? {}).toSorted()).toEqual(['x', 'y']);
    const keys = new Set(allKeys(JSON.parse(JSON.stringify(parsed))));
    for (const stripped of [
      'input',
      'tigerLine',
      'tigerLineId',
      'addressComponents',
      'zip',
      'streetName',
      'geographies',
      'coordinates',
      'benchmark',
      'benchmarkName',
    ]) {
      expect(keys.has(stripped)).toBe(false);
    }
  });

  it('prints every kept value as a placeholder in JSON, template literals, String() and inspect', () => {
    const parsed = locationsResponseSchema.parse(recordings.statehouseLocations);
    const [match] = parsed.addressMatches;
    if (match === undefined) {
      throw new Error('recording lost its match');
    }
    const secrets: ReadonlyArray<Secret> = [match.matchedAddress, match.point.x, match.point.y];
    const rendered = [
      JSON.stringify(parsed),
      inspect(parsed, { depth: 10 }),
      ...secrets.flatMap((secret) => [
        `${secret}`,
        String(secret),
        inspect(secret),
        JSON.stringify(secret),
      ]),
    ].join('\n');
    for (const fragment of [
      ...pointLeakFragments(recordings.statehousePoint),
      'WASHINGTON',
      '46204',
      'INDIANAPOLIS',
    ]) {
      expect(rendered.toLowerCase()).not.toContain(fragment.toLowerCase());
    }
    expect(match.matchedAddress.label).toBe(MATCHED_ADDRESS_SECRET_LABEL);
    expect(`${match.point.x}`).toBe('[redacted matched-point-x]');
    expect(`${match.point.y}`).toBe('[redacted matched-point-y]');
    expect(`${match.matchedAddress}`).toBe('[redacted matched-address]');
  });

  it('freezes what it hands out', () => {
    const parsed = locationsResponseSchema.parse(recordings.statehouseLocations);
    const [match] = parsed.addressMatches;
    expect(Object.isFrozen(match)).toBe(true);
    expect(Object.isFrozen(match?.point)).toBe(true);
  });

  it.each([
    ['longitude -180', { x: -180, y: 0 }],
    ['longitude 180', { x: 180, y: 0 }],
    ['latitude -90', { x: 0, y: -90 }],
    ['latitude 90', { x: 0, y: 90 }],
    ['the origin', { x: 0, y: 0 }],
  ])('accepts %s: the world’s edge is data, not a contract break', (_name, coordinates) => {
    const body = { result: { addressMatches: [{ matchedAddress: 'X', coordinates }] } };
    const parsed = locationsResponseSchema.safeParse(body);
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.addressMatches[0]?.point.x.reveal()).toBe(String(coordinates.x));
    }
  });

  it.each([
    ['longitude past 180', { x: 180.0000001, y: 0 }],
    ['longitude below -180', { x: -180.0000001, y: 0 }],
    ['latitude past 90', { x: 0, y: 90.0000001 }],
    ['latitude below -90', { x: 0, y: -90.0000001 }],
    ['a string longitude', { x: '-86.1', y: 0 }],
    ['a null latitude', { x: 0, y: null }],
    ['a boolean longitude', { x: true, y: 0 }],
    ['an array longitude', { x: [1], y: 0 }],
    ['no latitude', { x: 0 }],
    ['no coordinates', undefined],
  ])(
    'rejects %s, and the issue names a bound or a type, never the value',
    async (_name, coordinates) => {
      const scripted = scriptedFetch([
        respondJson({ result: { addressMatches: [{ matchedAddress: 'X', coordinates }] } }),
      ]);
      const http = createHttpClient({ fetch: scripted.fetch, clock: instantClock(FIXED_NOW) });
      const rejection = await rejectionOf(
        locateAddress(http, fixtureAddressInput(STATEHOUSE_FIXTURE.input), 'census2020'),
      );
      expect(rejection).toBeInstanceOf(HttpSchemaMismatchError);
      const rendered = describeThrown(rejection);
      expect(rendered).not.toMatch(/180\.0000001|90\.0000001|-86\.1/);
      expect(scripted.callCount()).toBe(1);
    },
  );
});

describe('pointGeographiesResponseSchema keeps the layers and strips the point echo (AC3)', () => {
  it('parses the recorded coordinates body to geographies alone, with the echoed point gone', () => {
    const parsed = pointGeographiesResponseSchema.parse(recordings.statehousePointGeographies);
    expect(Object.keys(parsed)).toEqual(['geographies']);
    const keys = new Set(allKeys(parsed));
    for (const stripped of ['input', 'location', 'vintage', 'vintageName', 'benchmark', 'result']) {
      expect(keys.has(stripped)).toBe(false);
    }
    const rendered = JSON.stringify(parsed);
    for (const fragment of pointLeakFragments(recordings.statehousePoint)) {
      expect(rendered).not.toContain(fragment);
    }
  });

  it('keeps every feature field of the three district layers for resolution to read', () => {
    const parsed = pointGeographiesResponseSchema.parse(recordings.statehousePointGeographies);
    const layers = Object.entries(parsed.geographies);
    expect(layers).toHaveLength(3);
    for (const [, features] of layers) {
      const [feature] = features;
      expect(feature).toHaveProperty('GEOID');
      expect(feature).toHaveProperty('BASENAME');
    }
  });

  it.each([
    ['no result', {}],
    ['no geographies', { result: {} }],
    ['geographies as a string', { result: { geographies: 'x' } }],
    ['geographies as a list', { result: { geographies: [] } }],
    [
      'a layer that is a string',
      { result: { geographies: { '120th Congressional Districts': 'x' } } },
    ],
    ['a layer of strings', { result: { geographies: { '120th Congressional Districts': ['x'] } } }],
    ['a null layer', { result: { geographies: { '120th Congressional Districts': null } } }],
  ])('rejects %s', (_name, body) => {
    expect(pointGeographiesResponseSchema.safeParse(body).success).toBe(false);
  });

  it('accepts an empty geographies object: no layer at that point is data that resolves to layer-missing', () => {
    expect(pointGeographiesResponseSchema.safeParse({ result: { geographies: {} } }).success).toBe(
      true,
    );
  });
});

describe('geocoderResponseSchema is unchanged for Current: the address echo and coordinates still never survive', () => {
  it('drops the input echo, coordinates, address components and the TIGER line from a Current match', () => {
    const parsed = geocoderResponseSchema.parse(recordings.statehouseCurrent);
    const keys = new Set(allKeys(JSON.parse(JSON.stringify(parsed))));
    for (const stripped of ['input', 'coordinates', 'addressComponents', 'tigerLine', 'zip']) {
      expect(keys.has(stripped)).toBe(false);
    }
    const rendered = JSON.stringify(parsed).toLowerCase();
    expect(rendered).not.toContain('washington');
    expect(rendered).not.toContain('46204');
  });
});
