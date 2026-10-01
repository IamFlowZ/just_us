/**
 * The resident's address as the program holds it: validated once, then opaque everywhere except
 * the one URL only the HTTP client sees.
 */
import { createSecret, err, ok, type Result, type Secret } from '@just-us/shared';
import { CENSUS_ONELINE_ADDRESS_MAX_LENGTH } from './census/geocoder-constants.js';

/** The label an {@link AddressInput} prints as: `[redacted address-input]`. */
export const ADDRESS_INPUT_SECRET_LABEL = 'address-input' as const;

declare const addressInputBrand: unique symbol;

/**
 * A resident's one-line address: trimmed, internal whitespace collapsed to single spaces, 1–100
 * characters. Opaque: JSON, template literals, String() and util.inspect print
 * "[redacted address-input]". Only parseAddressInput produces one (brand), so neither an unvalidated
 * string nor a hand-made Secret can reach the geocoder.
 */
export type AddressInput = Secret<typeof ADDRESS_INPUT_SECRET_LABEL> & {
  readonly [addressInputBrand]: true;
};

/** Why an address was rejected before anything left the process. */
export const INVALID_ADDRESS_REASONS = ['empty', 'too-long'] as const;

/** One of {@link INVALID_ADDRESS_REASONS}. */
export type InvalidAddressReason = (typeof INVALID_ADDRESS_REASONS)[number];

/** Log-safe: says what is wrong, never echoes the input. */
export interface InvalidAddressInput {
  readonly kind: 'invalid-address';
  readonly reason: InvalidAddressReason;
  readonly maxLength: typeof CENSUS_ONELINE_ADDRESS_MAX_LENGTH;
}

const WHITESPACE_RUN = /\s+/g;

function invalidAddress(reason: InvalidAddressReason): InvalidAddressInput {
  return Object.freeze({
    kind: 'invalid-address',
    reason,
    maxLength: CENSUS_ONELINE_ADDRESS_MAX_LENGTH,
  });
}

/**
 * Validates before anything leaves the process, so the Census's HTTP 400 for empty or over-long
 * input can never occur. The raw string is not kept: only the normalized form, wrapped.
 */
export function parseAddressInput(raw: string): Result<AddressInput, InvalidAddressInput> {
  const normalized = raw.replace(WHITESPACE_RUN, ' ').trim();
  if (normalized.length === 0) {
    return err(invalidAddress('empty'));
  }
  if (normalized.length > CENSUS_ONELINE_ADDRESS_MAX_LENGTH) {
    return err(invalidAddress('too-long'));
  }
  // The brand exists only in the type system; this is the one place that grants it.
  return ok(createSecret(ADDRESS_INPUT_SECRET_LABEL, normalized) as AddressInput);
}
