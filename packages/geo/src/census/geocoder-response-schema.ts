/**
 * The zod boundaries for the geocoder's three JSON answers. Each keeps only what resolution needs
 * and drops everything that could identify the resident: the request echo (the address, or the
 * point), address components and the TIGER line id never survive the parse. The one location value
 * kept, the fallback's matched point, is wrapped in Secrets at the boundary.
 */
import { createSecret, type Secret } from '@just-us/shared';
import { z } from 'zod';

/** The label a {@link MatchedAddress} prints as: `[redacted matched-address]`. */
export const MATCHED_ADDRESS_SECRET_LABEL = 'matched-address' as const;

/** The Census's normalized form of what it matched, e.g. "200 W WASHINGTON ST, INDIANAPOLIS, IN, 46204". */
export type MatchedAddress = Secret<typeof MATCHED_ADDRESS_SECRET_LABEL>;

/** A TIGERweb feature, opaque at the boundary; resolve-districts parses only the three district layers. */
export type GeographyFeature = Readonly<Record<string, unknown>>;

/**
 * Layer name → features, as both geographies responses carry them. Any layer names and any feature
 * fields are accepted (the Census renames layers).
 */
export type Geographies = Readonly<Record<string, ReadonlyArray<GeographyFeature>>>;

/** One place the Census matched, with the geographies it lies in. */
export interface GeocoderAddressMatch {
  readonly matchedAddress: MatchedAddress;
  readonly geographies: Geographies;
}

/**
 * The privacy-minimal DTO for geographies/onelineaddress. Not declared, so zod strips them before
 * the parse returns:
 *   result.input               — echoes the request, including the resident's address
 *   addressMatches[].coordinates, .addressComponents (street, ZIP), .tigerLine
 */
export interface GeocoderResponse {
  readonly addressMatches: ReadonlyArray<GeocoderAddressMatch>;
}

/** The label the x half of a {@link MatchedPoint} prints as: `[redacted matched-point-x]`. */
export const MATCHED_POINT_X_SECRET_LABEL = 'matched-point-x' as const;

/** The label the y half of a {@link MatchedPoint} prints as: `[redacted matched-point-y]`. */
export const MATCHED_POINT_Y_SECRET_LABEL = 'matched-point-y' as const;

/**
 * Where a benchmark placed the matched address: NAD83 decimal degrees, x = longitude, y = latitude.
 * Each value is kept in its String() form, the shortest round-trip representation and also what the
 * URL carries. A point is as identifying as the address, so each half is a Secret: JSON, template
 * literals, String() and util.inspect print "[redacted matched-point-x]". It exists only between
 * locationsResponseSchema and buildPointGeographiesUrl. No output type, miss or error has a slot for it.
 */
export interface MatchedPoint {
  readonly x: Secret<typeof MATCHED_POINT_X_SECRET_LABEL>;
  readonly y: Secret<typeof MATCHED_POINT_Y_SECRET_LABEL>;
}

/** One place a benchmark's address ranges matched. */
export interface LocatedAddressMatch {
  readonly matchedAddress: MatchedAddress;
  readonly point: MatchedPoint;
}

/**
 * The privacy-minimal DTO for locations/onelineaddress. zod strips everything not declared:
 * result.input (echoes the address), tigerLine, addressComponents (street, ZIP). The endpoint returns
 * no geographies, and this type has no slot for any. So no 2020-vintage district can enter the
 * program, by construction.
 */
export interface LocationsResponse {
  readonly addressMatches: ReadonlyArray<LocatedAddressMatch>;
}

/**
 * The Current-vintage layers at one point. Stripped: result.input, which echoes the point. An empty
 * record is valid data (no layer at that point) and resolves to `layer-missing`.
 */
export interface PointGeographiesResponse {
  readonly geographies: Geographies;
}

/** The matched address, wrapped the moment it is parsed; the plain string never leaves the transform. */
const matchedAddressSchema = z
  .string()
  .transform((value): MatchedAddress => createSecret(MATCHED_ADDRESS_SECRET_LABEL, value));

/**
 * Tolerant of any layer names and feature fields on purpose: if the Census ignored `layers=`, its
 * default layers (some without `STATE`) would come back, and a strict per-feature schema would
 * reject a response that still holds every district we need. resolve-districts applies strictness
 * to the three layers it reads.
 */
const geographiesSchema = z.record(z.string(), z.array(z.record(z.string(), z.unknown())));

const LONGITUDE_LIMIT_DEGREES = 180;
const LATITUDE_LIMIT_DEGREES = 90;

/**
 * Range-checked first. A failure is an HttpSchemaMismatchError naming the path and zod's bound-only
 * message ("expected number to be <=180"), never the value. Then each half is wrapped in a Secret.
 * No custom refinement or message here may interpolate a coordinate.
 */
const matchedPointSchema = z
  .object({
    x: z.number().min(-LONGITUDE_LIMIT_DEGREES).max(LONGITUDE_LIMIT_DEGREES),
    y: z.number().min(-LATITUDE_LIMIT_DEGREES).max(LATITUDE_LIMIT_DEGREES),
  })
  .transform(
    (coordinates): MatchedPoint =>
      Object.freeze({
        x: createSecret(MATCHED_POINT_X_SECRET_LABEL, String(coordinates.x)),
        y: createSecret(MATCHED_POINT_Y_SECRET_LABEL, String(coordinates.y)),
      }),
  );

/** geographies/onelineaddress: the Current request (M1-07, unchanged). */
export const geocoderResponseSchema: z.ZodType<GeocoderResponse> = z
  .object({
    result: z.object({
      addressMatches: z.array(
        z.object({ matchedAddress: matchedAddressSchema, geographies: geographiesSchema }),
      ),
    }),
  })
  .transform((body): GeocoderResponse => ({ addressMatches: body.result.addressMatches }));

/** locations/onelineaddress: the fallback benchmark's address match, matched address and point only. */
export const locationsResponseSchema: z.ZodType<LocationsResponse> = z
  .object({
    result: z.object({
      addressMatches: z.array(
        z.object({ matchedAddress: matchedAddressSchema, coordinates: matchedPointSchema }),
      ),
    }),
  })
  .transform(
    (body): LocationsResponse => ({
      addressMatches: body.result.addressMatches.map(({ matchedAddress, coordinates }) =>
        Object.freeze({ matchedAddress, point: coordinates }),
      ),
    }),
  );

/** geographies/coordinates: the Current-vintage district layers at the fallback's matched point. */
export const pointGeographiesResponseSchema: z.ZodType<PointGeographiesResponse> = z
  .object({ result: z.object({ geographies: geographiesSchema }) })
  .transform((body): PointGeographiesResponse => ({ geographies: body.result.geographies }));
