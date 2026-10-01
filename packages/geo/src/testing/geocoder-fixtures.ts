/**
 * Test support for the recorded geocoder fixtures: where they live, how to read one back, and pure
 * transforms that derive the drift and failure variants from a recorded body. Nothing derived is
 * ever written to `census/fixtures/`, which holds recorded exchanges only (CLAUDE.md: recorded,
 * never fabricated). Each transform returns a new object and documents what it changes.
 */
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fixtureFileName, recordedExchangeSchema, unwrapOrThrow } from '@just-us/shared';
import { z } from 'zod';
import { parseAddressInput } from '../address-input.js';
import { buildGeocoderUrl } from '../census/geocoder-client.js';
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

/** A recorded response body as JSON, every field kept (unlike the privacy-minimal DTO). */
export const rawGeocoderBodySchema = z.looseObject({
  result: z.looseObject({ addressMatches: z.array(rawAddressMatchSchema) }),
});

/** The parsed JSON of a recorded geocoder response. */
export type RawGeocoderBody = z.output<typeof rawGeocoderBodySchema>;
type RawAddressMatch = z.output<typeof rawAddressMatchSchema>;
type RawGeographies = z.output<typeof rawGeographiesSchema>;
type RawFeature = z.output<typeof rawFeatureSchema>;

/** The geocoder URL for a fixture input; throws if the input is not a valid address. */
export function geocoderUrlForFixture(input: string): URL {
  const address = unwrapOrThrow(
    parseAddressInput(input),
    (problem) => new Error(`Fixture input is not a valid address (${problem.reason})`),
  );
  return buildGeocoderUrl(address);
}

/** The fixture file that replayFetch serves for `input`. */
export function geocoderFixturePath(input: string): string {
  return join(GEOCODER_FIXTURE_DIRECTORY, fixtureFileName('GET', geocoderUrlForFixture(input)));
}

/**
 * The recorded JSON body for a fixture input, parsed but untouched. Throws when the file is
 * missing (re-run the recorder), was recorded for another URL, or is not a 200 JSON exchange.
 */
export async function loadRecordedGeocoderBody(input: string): Promise<RawGeocoderBody> {
  const url = geocoderUrlForFixture(input);
  const file = geocoderFixturePath(input);
  const exchange = recordedExchangeSchema.parse(JSON.parse(await readFile(file, 'utf8')));
  if (exchange.request.url !== url.href) {
    throw new Error(`Fixture ${file} was recorded for another URL`);
  }
  if (exchange.response.status !== 200 || exchange.response.bodyEncoding !== 'utf8') {
    throw new Error(`Fixture ${file} is not a 200 JSON exchange`);
  }
  return rawGeocoderBodySchema.parse(JSON.parse(exchange.response.body));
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

function mapFirstMatchGeographies(
  body: RawGeocoderBody,
  transform: (geographies: RawGeographies) => RawGeographies,
): RawGeocoderBody {
  return mapAddressMatches(body, ([first, ...rest]) => {
    if (first === undefined) {
      throw new Error('The fixture body has no address match to derive a variant from');
    }
    return [{ ...first, geographies: transform(first.geographies) }, ...rest];
  });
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

function mapSeatFeatures(
  body: RawGeocoderBody,
  seat: CensusDistrictSeat,
  transform: (features: ReadonlyArray<RawFeature>) => RawFeature[],
): RawGeocoderBody {
  return mapFirstMatchGeographies(body, (geographies) => {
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
  return mapFirstMatchGeographies(body, (geographies) => {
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

/** Drops the seat's layer key, the observed form of "no feature in this layer". */
export function withoutLayer(body: RawGeocoderBody, seat: CensusDistrictSeat): RawGeocoderBody {
  return mapFirstMatchGeographies(body, (geographies) => {
    const key = layerKeyOf(geographies, seat);
    return Object.fromEntries(
      Object.entries(geographies).filter(([candidate]) => candidate !== key),
    );
  });
}

/** Keeps the seat's layer key with an empty feature list. */
export function withEmptyLayer(body: RawGeocoderBody, seat: CensusDistrictSeat): RawGeocoderBody {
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

/** Replaces the seat's feature with the Census's "not defined" placeholder. */
export function withPlaceholderFeature(
  body: RawGeocoderBody,
  seat: CensusDistrictSeat,
): RawGeocoderBody {
  return mapSeatFeatures(body, seat, () => [{ ...PLACEHOLDER_FEATURES[seat] }]);
}

/** An ambiguous response: the first body with every body's matches, in order. */
export function withMatches(
  ...bodies: readonly [RawGeocoderBody, ...ReadonlyArray<RawGeocoderBody>]
): RawGeocoderBody {
  const [first] = bodies;
  return mapAddressMatches(first, () => bodies.flatMap((body) => body.result.addressMatches));
}

/** Moves every district feature to another state: STATE and the GEOID prefix become `stateFips`. */
export function withStateFips(body: RawGeocoderBody, stateFips: string): RawGeocoderBody {
  return mapFirstMatchGeographies(body, (geographies) =>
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
  return mapFirstMatchGeographies(body, (geographies) => ({
    ...geographies,
    [key]: [...features],
  }));
}

/** Sets one field on the seat's feature(s): an extra field to ignore, or a contradicting value. */
export function withFeatureField(
  body: RawGeocoderBody,
  seat: CensusDistrictSeat,
  field: string,
  value: unknown,
): RawGeocoderBody {
  return mapSeatFeatures(body, seat, (features) =>
    features.map((feature) => ({ ...feature, [field]: value })),
  );
}

/** Deletes one field from the seat's feature(s). */
export function withoutFeatureField(
  body: RawGeocoderBody,
  seat: CensusDistrictSeat,
  field: string,
): RawGeocoderBody {
  return mapSeatFeatures(body, seat, (features) =>
    features.map((feature) => withoutKey(feature, field)),
  );
}

/** `count` copies of the seat's first feature in its layer. */
export function withFeatures(
  body: RawGeocoderBody,
  seat: CensusDistrictSeat,
  count: number,
): RawGeocoderBody {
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
  return mapFirstMatchGeographies(body, (geographies) => {
    const key = layerKeyOf(geographies, 'congressional');
    const features = (geographies[key] ?? []).map((feature) => ({ ...feature, CDSESSN: '119' }));
    return { ...geographies, '119th Congressional Districts': features };
  });
}
