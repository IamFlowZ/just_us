/**
 * The form body's boundary: FormData → the raw address, or "malformed". Nothing here returns or
 * logs a zod issue, because an issue could quote the input.
 */
import { z } from 'zod';

/** The one field's name, shared by the form and the route. */
export const LOOKUP_ADDRESS_FIELD = 'address' as const;

/** Generous cap on what is read from the body before parseAddressInput applies the Census's 100. */
export const LOOKUP_FORM_FIELD_MAX_CHARACTERS = 1_000;

export const lookupFormSchema = z.object({
  [LOOKUP_ADDRESS_FIELD]: z.string().max(LOOKUP_FORM_FIELD_MAX_CHARACTERS),
});

/** What the form held. */
export type LookupFormParse =
  | { readonly kind: 'parsed'; readonly rawAddress: string }
  | { readonly kind: 'malformed' };

const MALFORMED: LookupFormParse = Object.freeze({ kind: 'malformed' });

/**
 * A missing field reads as empty (parseAddressInput then reports "empty"). A File entry, a repeated
 * field or an over-long value is malformed.
 */
export function parseLookupForm(formData: FormData): LookupFormParse {
  const values = formData.getAll(LOOKUP_ADDRESS_FIELD);
  if (values.length === 0) {
    return Object.freeze({ kind: 'parsed', rawAddress: '' });
  }
  if (values.length > 1) {
    return MALFORMED;
  }
  const parsed = lookupFormSchema.safeParse({ [LOOKUP_ADDRESS_FIELD]: values[0] });
  return parsed.success
    ? Object.freeze({ kind: 'parsed', rawAddress: parsed.data[LOOKUP_ADDRESS_FIELD] })
    : MALFORMED;
}
