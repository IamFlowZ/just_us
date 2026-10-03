/**
 * Test support for the recorded geocoder fixtures: where they live, how to read one back, pure
 * transforms that derive the drift and failure variants from a recorded body, and a fetch that
 * simulates a TIGER Current gap over real recordings. Nothing derived is ever written to
 * `census/fixtures/`, which holds recorded exchanges only (CLAUDE.md: recorded, never fabricated).
 * Each transform returns a new object and documents what it changes.
 */
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  type FetchFunction,
  fixtureFileName,
  recordedExchangeSchema,
  unwrapOrThrow,
} from '@just-us/shared';
import { z } from 'zod';
import { type AddressInput, parseAddressInput } from '../address-input.js';
import {
  buildGeocoderUrl,
  buildLocationsUrl,
  buildPointGeographiesUrl,
} from '../census/geocoder-client.js';
import {
  CENSUS_POINT_GEOGRAPHIES_ENDPOINT,
  type GeocoderBenchmark,
} from '../census/geocoder-constants.js';
import { locationsResponseSchema } from '../census/geocoder-response-schema.js';
import { recognizeDistrictLayerKey } from '../districts/district-layers.js';
import type { CensusDistrictSeat } from '../districts/district-seats.js';
import { formatOrdinal } from '../format-ordinal.js';

/** `packages/geo/src/census/fixtures`, resolved from this file so the working directory never matters. */
export const GEOCODER_FIXTURE_DIRECTORY = fileURLToPath(
  new URL('../census/fixtures/', import.meta.url),
);

const rawFeatureSchema = z.record(z.string(), z.unknown());
const rawGeographiesSchema = z.record(z.string(), z.array(rawFeatureSchema));
const rawAddressMatchSchema = z.looseObject({
  matchedAddress: z.string(),
  geographies: rawGeographiesSchema,
});

/** A recorded geographies/onelineaddress body as JSON, every field kept (unlike the privacy-minimal DTO). */
export const rawGeocoderBodySchema = z.looseObject({
  result: z.looseObject({ addressMatches: z.array(rawAddressMatchSchema) }),
});

/** The parsed JSON of a recorded geographies/onelineaddress response. */
export type RawGeocoderBody = z.output<typeof rawGeocoderBodySchema>;

/** A recorded geographies/coordinates body, every field kept (the `result.input` point echo too). */
export const rawPointGeographiesBodySchema = z.looseObject({
  result: z.looseObject({ geographies: rawGeographiesSchema }),
});

/** The parsed JSON of a recorded geographies/coordinates response. */
export type RawPointGeographiesBody = z.output<typeof rawPointGeographiesBodySchema>;

/** A recorded locations/onelineaddress body, every field kept (tigerLine, addressComponents too). */
export const rawLocationsBodySchema = z.looseObject({
  result: z.looseObject({
    addressMatches: z.array(
      z.looseObject({
        matchedAddress: z.string(),
        coordinates: z.object({ x: z.number(), y: z.number() }),
      }),
    ),
  }),
});

/** The parsed JSON of a recorded locations/onelineaddress response. */
export type RawLocationsBody = z.output<typeof rawLocationsBodySchema>;

/** Either recorded body that carries district geographies. */
export type RawGeographiesBody = RawGeocoderBody | RawPointGeographiesBody;

type RawAddressMatch = z.output<typeof rawAddressMatchSchema>;
type RawGeographies = z.output<typeof rawGeographiesSchema>;
type RawFeature = z.output<typeof rawFeatureSchema>;

/** A fixture input as the client takes it; throws if the input is not a valid address. */
export function fixtureAddressInput(input: string): AddressInput {
  return unwrapOrThrow(
    parseAddressInput(input),
    (problem) => new Error(`Fixture input is not a valid address (${problem.reason})`),
  );
}

/** The geographies/onelineaddress URL for a fixture input. */
export function geocoderUrlForFixture(input: string): URL {
  return buildGeocoderUrl(fixtureAddressInput(input));
}

/** The locations/onelineaddress URL for a fixture input in `benchmark`'s address list. */
export function locationsUrlForFixture(input: string, benchmark: GeocoderBenchmark): URL {
  return buildLocationsUrl(fixtureAddressInput(input), benchmark);
}

/** The fixture file that replayFetch serves for `url`. */
export function recordedFixturePath(url: URL): string {
  return join(GEOCODER_FIXTURE_DIRECTORY, fixtureFileName('GET', url));
}

/** The fixture file that replayFetch serves for `input`'s geographies/onelineaddress request. */
export function geocoderFixturePath(input: string): string {
  return recordedFixturePath(geocoderUrlForFixture(input));
}

/**
 * The recorded JSON body for any URL, parsed but untouched. Throws when the file is missing (re-run
 * the recorder), was recorded for another URL, or is not a 200 JSON exchange. Messages name the file,
 * never the URL (a coordinates URL carries a point).
 */
export async function loadRecordedBody(url: URL): Promise<unknown> {
  const file = recordedFixturePath(url);
  const exchange = recordedExchangeSchema.parse(JSON.parse(await readFile(file, 'utf8')));
  if (exchange.request.url !== url.href) {
    throw new Error(`Fixture ${file} was recorded for another URL`);
  }
  if (exchange.response.status !== 200 || exchange.response.bodyEncoding !== 'utf8') {
    throw new Error(`Fixture ${file} is not a 200 JSON exchange`);
  }
  return JSON.parse(exchange.response.body);
}

/** The recorded geographies/onelineaddress (Current) body for a fixture input. */
export async function loadRecordedGeocoderBody(input: string): Promise<RawGeocoderBody> {
  return rawGeocoderBodySchema.parse(await loadRecordedBody(geocoderUrlForFixture(input)));
}

/** The recorded locations/onelineaddress body for a fixture input in `benchmark`'s address list. */
export async function loadRecordedLocationsBody(
  input: string,
  benchmark: GeocoderBenchmark,
): Promise<RawLocationsBody> {
  return rawLocationsBodySchema.parse(
    await loadRecordedBody(locationsUrlForFixture(input, benchmark)),
  );
}

/**
 * The coordinates body recorded at the point of the recorded `benchmark` location for `input`. The
 * point goes from the parsed location straight into buildPointGeographiesUrl, the production reveal
 * site; this loader never handles it as text.
 */
export async function loadRecordedPointGeographiesBody(
  input: string,
  benchmark: GeocoderBenchmark,
): Promise<RawPointGeographiesBody> {
  const located = locationsResponseSchema.parse(await loadRecordedLocationsBody(input, benchmark));
  const [location, ...otherLocations] = located.addressMatches;
  if (location === undefined || otherLocations.length > 0) {
    throw new Error(
      `The recorded ${benchmark} location has ${located.addressMatches.length} matches, not one`,
    );
  }
  return rawPointGeographiesBodySchema.parse(
    await loadRecordedBody(buildPointGeographiesUrl(location.point)),
  );
}

/** A response for `fetch`: the body as the geocoder would send it. */
export function geocoderJsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json;charset=UTF-8' },
  });
}

function mapAddressMatches(
  body: RawGeocoderBody,
  transform: (matches: ReadonlyArray<RawAddressMatch>) => RawAddressMatch[],
): RawGeocoderBody {
  return {
    ...body,
    result: { ...body.result, addressMatches: transform(body.result.addressMatches) },
  };
}

function isPointGeographiesBody(body: RawGeographiesBody): body is RawPointGeographiesBody {
  return 'geographies' in body.result;
}

/**
 * A new body with the district geographies of `body` replaced: `result.geographies` on a
 * coordinates body, the first match's `geographies` otherwise. `body` itself is left as it is.
 */
function replaceDistrictGeographies<Body extends RawGeographiesBody>(
  body: Body,
  transform: (geographies: RawGeographies) => RawGeographies,
): Body {
  if (isPointGeographiesBody(body)) {
    return {
      ...body,
      result: { ...body.result, geographies: transform(body.result.geographies) },
    };
  }
  const [first, ...otherMatches] = body.result.addressMatches;
  if (first === undefined) {
    throw new Error('The fixture body has no address match to derive a variant from');
  }
  return {
    ...body,
    result: {
      ...body.result,
      addressMatches: [{ ...first, geographies: transform(first.geographies) }, ...otherMatches],
    },
  };
}

/**
 * A copy of `body`, of the same kind, with its district geographies transformed. The copy is deep,
 * so a variant shares no nested object with the recorded body other tests read.
 */
function mapDistrictGeographies<Body extends RawGeographiesBody>(
  body: Body,
  transform: (geographies: RawGeographies) => RawGeographies,
): Body {
  return replaceDistrictGeographies(structuredClone(body), transform);
}

function layerKeyOf(geographies: RawGeographies, seat: CensusDistrictSeat): string {
  const key = Object.keys(geographies).find(
    (candidate) => recognizeDistrictLayerKey(candidate)?.seat === seat,
  );
  if (key === undefined) {
    throw new Error(`The fixture body has no ${seat} layer to derive a variant from`);
  }
  return key;
}

function mapSeatFeatures<Body extends RawGeographiesBody>(
  body: Body,
  seat: CensusDistrictSeat,
  transform: (features: ReadonlyArray<RawFeature>) => RawFeature[],
): Body {
  return mapDistrictGeographies(body, (geographies) => {
    const key = layerKeyOf(geographies, seat);
    return { ...geographies, [key]: transform(geographies[key] ?? []) };
  });
}

function renameSeatLayer(
  body: RawGeocoderBody,
  seat: CensusDistrictSeat,
  newKey: string,
  transformFeature: (feature: RawFeature) => RawFeature,
): RawGeocoderBody {
  return mapDistrictGeographies(body, (geographies) => {
    const oldKey = layerKeyOf(geographies, seat);
    const renamed = Object.entries(geographies).map(([key, features]): [string, RawFeature[]] =>
      key === oldKey ? [newKey, features.map(transformFeature)] : [key, features],
    );
    return Object.fromEntries(renamed);
  });
}

function withoutKey(record: RawFeature, keyToDrop: string): RawFeature {
  return Object.fromEntries(Object.entries(record).filter(([key]) => key !== keyToDrop));
}

const CONGRESSIONAL_DISTRICT_FIELD = /^CD\d+$/;

/**
 * Renames the congressional layer to "<n>th Congressional Districts" and its `CD120` field to
 * `CD<n>`, as a Census republish would. `cdsessn` sets CDSESSN (matching or not); null deletes it.
 */
export function withCongressionalOrdinal(
  body: RawGeocoderBody,
  congressNumber: number,
  cdsessn: string | null,
): RawGeocoderBody {
  return renameSeatLayer(
    body,
    'congressional',
    `${formatOrdinal(congressNumber)} Congressional Districts`,
    (feature) => {
      const renamedFields = Object.fromEntries(
        Object.entries(feature).map(([key, value]): [string, unknown] =>
          CONGRESSIONAL_DISTRICT_FIELD.test(key) ? [`CD${congressNumber}`, value] : [key, value],
        ),
      );
      const withoutSession = withoutKey(renamedFields, 'CDSESSN');
      return cdsessn === null ? withoutSession : { ...withoutSession, CDSESSN: cdsessn };
    },
  );
}

/** Renames one legislative layer to "<year> State Legislative Districts - <chamber>" and sets LSY. */
export function withLegislativeYear(
  body: RawGeocoderBody,
  chamber: 'Upper' | 'Lower',
  year: number,
): RawGeocoderBody {
  return renameSeatLayer(
    body,
    chamber === 'Upper' ? 'stateSenate' : 'stateHouse',
    `${year} State Legislative Districts - ${chamber}`,
    (feature) => ({ ...feature, LSY: String(year) }),
  );
}

/** Drops the seat's layer key, the observed form of "no feature in this layer". Either body kind. */
export function withoutLayer<Body extends RawGeographiesBody>(
  body: Body,
  seat: CensusDistrictSeat,
): Body {
  return mapDistrictGeographies(body, (geographies) => {
    const key = layerKeyOf(geographies, seat);
    return Object.fromEntries(
      Object.entries(geographies).filter(([candidate]) => candidate !== key),
    );
  });
}

/** Keeps the seat's layer key with an empty feature list. Either body kind. */
export function withEmptyLayer<Body extends RawGeographiesBody>(
  body: Body,
  seat: CensusDistrictSeat,
): Body {
  return mapSeatFeatures(body, seat, () => []);
}

/**
 * The Census's "not defined" feature, copied from the Illinois (17) response verified live in
 * research §A4 (Lake Michigan, `geographies/coordinates`) and re-keyed to Indiana (18). Only the
 * fields research shows are included, plus BASENAME for the legislative layers as the design lists.
 */
export const PLACEHOLDER_FEATURES = {
  congressional: {
    GEOID: '18ZZ',
    CD120: 'ZZ',
    BASENAME: 'Congressional Districts not defined',
    NAME: 'Congressional Districts not defined',
    LSADC: '00',
    FUNCSTAT: 'F',
  },
  stateSenate: {
    GEOID: '18ZZZ',
    SLDU: 'ZZZ',
    BASENAME: 'State Senate Districts not defined',
    NAME: 'State Senate Districts not defined',
    LSADC: '00',
    FUNCSTAT: 'F',
  },
  stateHouse: {
    GEOID: '18ZZZ',
    SLDL: 'ZZZ',
    BASENAME: 'State House Districts not defined',
    NAME: 'State House Districts not defined',
    LSADC: '00',
    FUNCSTAT: 'F',
  },
} as const satisfies Readonly<Record<CensusDistrictSeat, RawFeature>>;

/** Replaces the seat's feature with the Census's "not defined" placeholder. Either body kind. */
export function withPlaceholderFeature<Body extends RawGeographiesBody>(
  body: Body,
  seat: CensusDistrictSeat,
): Body {
  return mapSeatFeatures(body, seat, () => [{ ...PLACEHOLDER_FEATURES[seat] }]);
}

/** An ambiguous response: the first body with every body's matches, in order. */
export function withMatches(
  ...bodies: readonly [RawGeocoderBody, ...ReadonlyArray<RawGeocoderBody>]
): RawGeocoderBody {
  const [first] = bodies;
  return mapAddressMatches(first, () => bodies.flatMap((body) => body.result.addressMatches));
}

/**
 * Moves every district feature to another state: STATE and the GEOID prefix become `stateFips`.
 * Either body kind.
 */
export function withStateFips<Body extends RawGeographiesBody>(
  body: Body,
  stateFips: string,
): Body {
  return mapDistrictGeographies(body, (geographies) =>
    Object.fromEntries(
      Object.entries(geographies).map(([key, features]): [string, RawFeature[]] => {
        if (recognizeDistrictLayerKey(key) === null) {
          return [key, features];
        }
        return [
          key,
          features.map((feature) => {
            const { GEOID: geoid } = feature;
            return {
              ...feature,
              STATE: stateFips,
              GEOID: `${stateFips}${String(geoid).slice(stateFips.length)}`,
            };
          }),
        ];
      }),
    ),
  );
}

/** Adds a layer the resolver must ignore (e.g. 'Unified School Districts'). */
export function withExtraLayer(
  body: RawGeocoderBody,
  key: string,
  features: ReadonlyArray<RawFeature>,
): RawGeocoderBody {
  return mapDistrictGeographies(body, (geographies) => ({
    ...geographies,
    [key]: [...features],
  }));
}

/**
 * Sets one field on the seat's feature(s): an extra field to ignore, or a contradicting value.
 * Either body kind.
 */
export function withFeatureField<Body extends RawGeographiesBody>(
  body: Body,
  seat: CensusDistrictSeat,
  field: string,
  value: unknown,
): Body {
  return mapSeatFeatures(body, seat, (features) =>
    features.map((feature) => ({ ...feature, [field]: value })),
  );
}

/** Deletes one field from the seat's feature(s). Either body kind. */
export function withoutFeatureField<Body extends RawGeographiesBody>(
  body: Body,
  seat: CensusDistrictSeat,
  field: string,
): Body {
  return mapSeatFeatures(body, seat, (features) =>
    features.map((feature) => withoutKey(feature, field)),
  );
}

/** `count` copies of the seat's first feature in its layer. Either body kind. */
export function withFeatures<Body extends RawGeographiesBody>(
  body: Body,
  seat: CensusDistrictSeat,
  count: number,
): Body {
  return mapSeatFeatures(body, seat, (features) => {
    const [first] = features;
    if (first === undefined) {
      throw new Error(`The fixture body's ${seat} layer has no feature to copy`);
    }
    return Array.from({ length: count }, () => ({ ...first }));
  });
}

/** Adds a second congressional layer ('119th …', CDSESSN '119') beside the recorded one. */
export function withDuplicateCongressionalLayer(body: RawGeocoderBody): RawGeocoderBody {
  return mapDistrictGeographies(body, (geographies) => {
    const key = layerKeyOf(geographies, 'congressional');
    const features = (geographies[key] ?? []).map((feature) => ({ ...feature, CDSESSN: '119' }));
    return { ...geographies, '119th Congressional Districts': features };
  });
}

/** A locations body with `count` copies of its first match: an ambiguous fallback. */
export function withLocationMatchCount(body: RawLocationsBody, count: number): RawLocationsBody {
  const [first] = body.result.addressMatches;
  if (first === undefined) {
    throw new Error('The locations body has no match to copy');
  }
  return {
    ...body,
    result: {
      ...body.result,
      addressMatches: Array.from({ length: count }, () => structuredClone(first)),
    },
  };
}

/** True for a geographies/coordinates request (whatever its query). */
function isPointGeographiesRequest(url: URL): boolean {
  return `${url.origin}${url.pathname}` === CENSUS_POINT_GEOGRAPHIES_ENDPOINT;
}

/**
 * Simulates a TIGER Current gap for a public-building fixture. The Current geographies request for
 * `gapInput` (its exact buildGeocoderUrl href) is answered with `noMatchBody`, the recorded no-match
 * body of NO_MATCH_FIXTURE. Every other request goes to `fetch` (replayFetch over the fixtures
 * directory), so the Census2020 locations and the coordinates exchanges are replayed by exact URL and
 * a wrong URL fails the test. `transformPointGeographies` derives a variant of the replayed coordinates
 * body before it is served, such as outside Indiana or a placeholder.
 */
export function currentGapFetch(input: {
  readonly fetch: FetchFunction;
  readonly gapInput: string;
  readonly noMatchBody: RawGeocoderBody;
  readonly transformPointGeographies?:
    | ((body: RawPointGeographiesBody) => RawPointGeographiesBody)
    | undefined;
}): FetchFunction {
  const gapHref = geocoderUrlForFixture(input.gapInput).href;
  const { transformPointGeographies } = input;
  return async (url, init) => {
    if (url.href === gapHref) {
      if (init.signal?.aborted === true) {
        throw init.signal.reason;
      }
      return geocoderJsonResponse(input.noMatchBody);
    }
    const response = await input.fetch(url, init);
    if (transformPointGeographies === undefined || !isPointGeographiesRequest(url)) {
      return response;
    }
    const recorded: unknown = await response.json();
    return geocoderJsonResponse(
      transformPointGeographies(rawPointGeographiesBodySchema.parse(recorded)),
      response.status,
    );
  };
}
