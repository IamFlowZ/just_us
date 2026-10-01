import { inspect } from 'node:util';
import { describe, expect, it } from 'vitest';
import {
  GEOCODER_FIXTURE_ADDRESSES,
  NO_MATCH_FIXTURE,
  STATEHOUSE_FIXTURE,
} from '../testing/geocoder-fixture-addresses.js';
import {
  loadRecordedGeocoderBody,
  withExtraLayer,
  withFeatureField,
} from '../testing/geocoder-fixtures.js';
import { type GeocoderResponse, geocoderResponseSchema } from './geocoder-response-schema.js';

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
