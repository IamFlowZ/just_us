/**
 * Pure resolution: a parsed geocoder response → the resident's four district codes, or a typed
 * miss. There is exactly one success exit and it needs all three Census districts, so a partial
 * result is impossible by construction.
 */
import { INDIANA_US_SENATE_DISTRICT_CODE } from '@just-us/db';
import { err, formatSchemaIssuePath, ok, type Result } from '@just-us/shared';
import { z } from 'zod';
import type {
  GeocoderResponse,
  GeographyFeature,
  MatchedAddress,
} from '../census/geocoder-response-schema.js';
import { CensusGeographyContractError } from '../errors.js';
import {
  type DistrictLayerKey,
  type LocatedDistrictLayers,
  locateDistrictLayers,
} from './district-layers.js';
import {
  CENSUS_DISTRICT_SEATS,
  type CensusDistrictSeat,
  type DistrictCodeSet,
} from './district-seats.js';
import {
  findIndianaDistrictByGeoid,
  INDIANA_STATE_FIPS,
  type IndianaDistrictReference,
} from './indiana-district-index.js';

/** Which Census maps answered: the numbers embedded in the layer keys. */
export interface CensusMapVintage {
  /** 120 today: from the layer key, asserted equal to CDSESSN. */
  readonly congressNumber: number;
  /** 2026: from "2026 State Legislative Districts - Upper" (informational). */
  readonly stateSenateMapYear: number;
  /** 2026: from "2026 State Legislative Districts - Lower" (informational). */
  readonly stateHouseMapYear: number;
}

/** The Census GEOID of each resolved district. */
export type CensusGeoidSet = { readonly [Seat in CensusDistrictSeat]: string };

/** All four codes, plus what the Census said about the three it resolved. */
export interface ResolvedDistrictCodes extends DistrictCodeSet {
  /** As the Census returned them ('1807', '18046', '18097'); cross-checked against districts.census_geoid by the lookup. */
  readonly censusGeoids: CensusGeoidSet;
  readonly mapVintage: CensusMapVintage;
}

/** A successful resolution. */
export interface DistrictResolution {
  /** All four codes, always: there is no partial variant. */
  readonly districts: ResolvedDistrictCodes;
  /**
   * For the resident's confirmation only: the Census silently corrects wrong ZIPs and typos.
   * Never logged, persisted, or copied into an error.
   */
  readonly matchedAddress: MatchedAddress;
}

/** The input did not identify exactly one place in Indiana. The resident can act: check the address. */
export type AddressMatchMiss =
  | { readonly kind: 'no-match' }
  /** 2..50; the candidates are never returned. */
  | { readonly kind: 'ambiguous'; readonly matchCount: number }
  /** The GEOID prefix of the first foreign district, e.g. '39'. */
  | { readonly kind: 'outside-indiana'; readonly stateFips: string };

/**
 * One Indiana place matched, but its geographies do not name all three districts: the card's
 * "typed DistrictResolutionError". Plain data that is returned, never thrown (nothing failed in our
 * code, so there is no stack to keep). No partial codes ever come with it.
 */
export type DistrictResolutionError =
  | {
      readonly kind: 'layer-missing';
      readonly seat: CensusDistrictSeat;
      readonly presentLayerKeys: ReadonlyArray<string>;
    }
  | {
      readonly kind: 'placeholder-district';
      readonly seat: CensusDistrictSeat;
      /** '18ZZ' or '18ZZZ'. */
      readonly censusGeoid: string;
    };

/** Every way resolution can end without districts. */
export type ResolutionMiss = AddressMatchMiss | DistrictResolutionError;

/** The `kind` of a {@link ResolutionMiss}. */
export type ResolutionMissKind = ResolutionMiss['kind'];

/** Every {@link ResolutionMissKind}, in check order. */
export const RESOLUTION_MISS_KINDS = [
  'no-match',
  'ambiguous',
  'outside-indiana',
  'layer-missing',
  'placeholder-district',
] as const satisfies ReadonlyArray<ResolutionMissKind>;

/** The Census's "not defined" feature: '18ZZ' (congressional), '18ZZZ' (state legislative). */
export const PLACEHOLDER_GEOID_PATTERN = /^\d{2}Z+$/;

/** Two-digit state FIPS, then the district part (digits, or Z placeholders). */
const DISTRICT_GEOID_PATTERN = /^\d{2}[0-9A-Z]+$/;
const STATE_FIPS_LENGTH = 2;
const DECIMAL_DIGITS_PATTERN = /^\d+$/;

/** The fields resolution reads from a district feature; every other field is ignored. */
const districtFeatureSchema = z.object({
  GEOID: z.string().regex(DISTRICT_GEOID_PATTERN),
  BASENAME: z.string(),
  STATE: z.string().optional(),
  CDSESSN: z.string().optional(),
});

type DistrictFeature = z.output<typeof districtFeatureSchema>;

/** A seat's layer and its one parsed feature. */
interface LocatedFeature {
  readonly layer: DistrictLayerKey;
  readonly feature: DistrictFeature;
}

type LocatedFeatures = Readonly<Partial<Record<CensusDistrictSeat, LocatedFeature>>>;
type CompleteFeatures = Readonly<Record<CensusDistrictSeat, LocatedFeature>>;

type FeatureSetCheck =
  | { readonly complete: true; readonly features: CompleteFeatures }
  | { readonly complete: false; readonly missingSeat: CensusDistrictSeat };

function stateFipsOf(censusGeoid: string): string {
  return censusGeoid.slice(0, STATE_FIPS_LENGTH);
}

/** Step 3 for one seat: an empty layer counts as absent; more than one feature, or a malformed one, throws. */
function readDistrictFeature(
  layer: DistrictLayerKey,
  features: ReadonlyArray<GeographyFeature> | undefined,
): LocatedFeature | undefined {
  if (features === undefined || features.length === 0) {
    return undefined;
  }
  if (features.length > 1) {
    throw new CensusGeographyContractError({
      violation: 'multiple-features',
      seat: layer.seat,
      detail: { layerKey: layer.key, featureCount: features.length },
    });
  }
  const parsed = districtFeatureSchema.safeParse(features[0]);
  if (!parsed.success) {
    throw new CensusGeographyContractError({
      violation: 'malformed-feature',
      seat: layer.seat,
      // Issue paths and codes only: never a value.
      detail: {
        layerKey: layer.key,
        issues: parsed.error.issues.map(
          (issue) => `${formatSchemaIssuePath(issue.path)}: ${issue.code}`,
        ),
      },
    });
  }
  return Object.freeze({ layer, feature: parsed.data });
}

function readDistrictFeatures(
  geographies: Readonly<Record<string, ReadonlyArray<GeographyFeature>>>,
  located: LocatedDistrictLayers,
): LocatedFeatures {
  const features: Partial<Record<CensusDistrictSeat, LocatedFeature>> = {};
  for (const seat of CENSUS_DISTRICT_SEATS) {
    const layer = located[seat];
    const feature =
      layer === undefined ? undefined : readDistrictFeature(layer, geographies[layer.key]);
    if (feature !== undefined) {
      features[seat] = feature;
    }
  }
  return Object.freeze(features);
}

/** Step 5: the first seat (in CENSUS_DISTRICT_SEATS order) without a feature, or all three. */
function checkFeatureSet(features: LocatedFeatures): FeatureSetCheck {
  const { congressional, stateSenate, stateHouse } = features;
  if (congressional === undefined) {
    return { complete: false, missingSeat: 'congressional' };
  }
  if (stateSenate === undefined) {
    return { complete: false, missingSeat: 'stateSenate' };
  }
  if (stateHouse === undefined) {
    return { complete: false, missingSeat: 'stateHouse' };
  }
  return { complete: true, features: { congressional, stateSenate, stateHouse } };
}

function assertCongressSession({ layer, feature }: LocatedFeature): void {
  const { CDSESSN: cdsessn } = feature;
  const matches =
    cdsessn !== undefined &&
    DECIMAL_DIGITS_PATTERN.test(cdsessn) &&
    Number(cdsessn) === layer.labelNumber;
  if (!matches) {
    throw new CensusGeographyContractError({
      violation: 'congress-session-mismatch',
      seat: layer.seat,
      detail: cdsessn === undefined ? { layerKey: layer.key } : { layerKey: layer.key, cdsessn },
    });
  }
}

/** Step 7 for one seat: the feature must agree with itself and with the seed. Throws on any contradiction. */
function verifyDistrictFeature(located: LocatedFeature): IndianaDistrictReference {
  const { layer, feature } = located;
  if (layer.seat === 'congressional') {
    assertCongressSession(located);
  }
  const geoid = feature.GEOID;
  if (feature.STATE !== undefined && feature.STATE !== stateFipsOf(geoid)) {
    throw new CensusGeographyContractError({
      violation: 'inconsistent-feature',
      seat: layer.seat,
      detail: { layerKey: layer.key, state: feature.STATE, geoid },
    });
  }
  const reference = findIndianaDistrictByGeoid(layer.seat, geoid);
  if (reference === undefined) {
    throw new CensusGeographyContractError({
      violation: 'unknown-district',
      seat: layer.seat,
      detail: { layerKey: layer.key, geoid },
    });
  }
  const basenameMatches =
    DECIMAL_DIGITS_PATTERN.test(feature.BASENAME) && Number(feature.BASENAME) === reference.number;
  if (!basenameMatches) {
    throw new CensusGeographyContractError({
      violation: 'inconsistent-feature',
      seat: layer.seat,
      detail: {
        layerKey: layer.key,
        basename: feature.BASENAME,
        geoid,
        expectedNumber: reference.number,
      },
    });
  }
  return reference;
}

/**
 * Pure: the checks run in a fixed order, each scanning all three seats before the next check
 * starts, so the reported miss never depends on key order in the JSON:
 *   1. match count (no-match, ambiguous) → 2. duplicate layers (throw) → 3. per-layer feature shape
 *   (throw) → 4. outside-indiana → 5. layer-missing → 6. placeholder-district → 7. per-feature
 *   consistency with the Congress number, the GEOID, and the seed (throw) → 8. the four codes.
 * Returns a full resolution or a miss. Throws CensusGeographyContractError when the Census data
 * contradicts itself. Never reads the matched address except to pass it through on success.
 */
export function resolveDistricts(
  response: GeocoderResponse,
): Result<DistrictResolution, ResolutionMiss> {
  const [match, ...otherMatches] = response.addressMatches;
  if (match === undefined) {
    return err(Object.freeze({ kind: 'no-match' }));
  }
  if (otherMatches.length > 0) {
    return err(Object.freeze({ kind: 'ambiguous', matchCount: response.addressMatches.length }));
  }

  const layerKeys = Object.keys(match.geographies);
  const located = locateDistrictLayers(layerKeys);
  const features = readDistrictFeatures(match.geographies, located);

  const foreign = CENSUS_DISTRICT_SEATS.map((seat) => features[seat]).find(
    (candidate) =>
      candidate !== undefined && stateFipsOf(candidate.feature.GEOID) !== INDIANA_STATE_FIPS,
  );
  if (foreign !== undefined) {
    return err(
      Object.freeze({ kind: 'outside-indiana', stateFips: stateFipsOf(foreign.feature.GEOID) }),
    );
  }

  const featureSet = checkFeatureSet(features);
  if (!featureSet.complete) {
    return err(
      Object.freeze({
        kind: 'layer-missing',
        seat: featureSet.missingSeat,
        presentLayerKeys: Object.freeze(layerKeys.toSorted()),
      }),
    );
  }
  const complete = featureSet.features;

  const placeholderSeat = CENSUS_DISTRICT_SEATS.find((seat) =>
    PLACEHOLDER_GEOID_PATTERN.test(complete[seat].feature.GEOID),
  );
  if (placeholderSeat !== undefined) {
    return err(
      Object.freeze({
        kind: 'placeholder-district',
        seat: placeholderSeat,
        censusGeoid: complete[placeholderSeat].feature.GEOID,
      }),
    );
  }

  const congressional = verifyDistrictFeature(complete.congressional);
  const stateSenate = verifyDistrictFeature(complete.stateSenate);
  const stateHouse = verifyDistrictFeature(complete.stateHouse);

  return ok(
    Object.freeze({
      districts: Object.freeze({
        congressional: congressional.code,
        usSenate: INDIANA_US_SENATE_DISTRICT_CODE,
        stateSenate: stateSenate.code,
        stateHouse: stateHouse.code,
        censusGeoids: Object.freeze({
          congressional: complete.congressional.feature.GEOID,
          stateSenate: complete.stateSenate.feature.GEOID,
          stateHouse: complete.stateHouse.feature.GEOID,
        }),
        mapVintage: Object.freeze({
          congressNumber: complete.congressional.layer.labelNumber,
          stateSenateMapYear: complete.stateSenate.layer.labelNumber,
          stateHouseMapYear: complete.stateHouse.layer.labelNumber,
        }),
      }),
      matchedAddress: match.matchedAddress,
    }),
  );
}
