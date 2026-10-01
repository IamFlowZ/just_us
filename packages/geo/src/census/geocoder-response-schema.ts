/**
 * The zod boundary for the geocoder's JSON. It keeps only what resolution needs and drops
 * everything that could identify the resident: the request echo, coordinates, address components
 * and the TIGER line id never survive the parse.
 */
import { createSecret, type Secret } from '@just-us/shared';
import { z } from 'zod';

/** The label a {@link MatchedAddress} prints as: `[redacted matched-address]`. */
export const MATCHED_ADDRESS_SECRET_LABEL = 'matched-address' as const;

/** The Census's normalized form of what it matched, e.g. "200 W WASHINGTON ST, INDIANAPOLIS, IN, 46204". */
export type MatchedAddress = Secret<typeof MATCHED_ADDRESS_SECRET_LABEL>;

/** A TIGERweb feature, opaque at the boundary; resolve-districts parses only the three district layers. */
export type GeographyFeature = Readonly<Record<string, unknown>>;

/** One place the Census matched, with the geographies it lies in. */
export interface GeocoderAddressMatch {
  readonly matchedAddress: MatchedAddress;
  /** Layer name → features. Any layer names and any feature fields are accepted (the Census renames layers). */
  readonly geographies: Readonly<Record<string, ReadonlyArray<GeographyFeature>>>;
}

/**
 * The privacy-minimal DTO. Not declared, so zod strips them before the parse returns:
 *   result.input               — echoes the request, including the resident's address
 *   addressMatches[].coordinates, .addressComponents (street, ZIP), .tigerLine
 */
export interface GeocoderResponse {
  readonly addressMatches: ReadonlyArray<GeocoderAddressMatch>;
}

/**
 * Tolerant of any layer names and feature fields on purpose: if the Census ignored `layers=`, its
 * default layers (some without `STATE`) would come back, and a strict per-feature schema would
 * reject a response that still holds every district we need. resolveDistricts applies strictness
 * to the three layers it reads.
 */
export const geocoderResponseSchema: z.ZodType<GeocoderResponse> = z
  .object({
    result: z.object({
      addressMatches: z.array(
        z.object({
          matchedAddress: z
            .string()
            .transform(
              (value): MatchedAddress => createSecret(MATCHED_ADDRESS_SECRET_LABEL, value),
            ),
          geographies: z.record(z.string(), z.array(z.record(z.string(), z.unknown()))),
        }),
      ),
    }),
  })
  .transform((body): GeocoderResponse => ({ addressMatches: body.result.addressMatches }));
