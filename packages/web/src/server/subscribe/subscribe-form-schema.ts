/**
 * The sign-up form's boundary: FormData → two raw strings, or "malformed". Nothing here returns or logs
 * a zod issue, because an issue could quote the input.
 */
import { z } from 'zod';

export const SUBSCRIBE_FIELDS = { email: 'email', selection: 'districts' } as const;

/** Generous cap on what is read from either field; a signed selection is about 220 characters. */
export const SUBSCRIBE_FIELD_MAX_CHARACTERS = 1_000;

export type SubscribeFormParse =
  | { readonly kind: 'parsed'; readonly rawEmail: string; readonly rawSelection: string }
  /** A file, a repeated field, or over {@link SUBSCRIBE_FIELD_MAX_CHARACTERS}. */
  | { readonly kind: 'malformed' };

const fieldSchema = z
  .array(z.string().max(SUBSCRIBE_FIELD_MAX_CHARACTERS))
  .max(1)
  .transform(([value]) => value ?? '');
const formSchema = z.object({ email: fieldSchema, selection: fieldSchema });

/** A missing field reads as empty: the checks after this one then say what is missing. */
export function parseSubscribeForm(formData: FormData): SubscribeFormParse {
  const parsed = formSchema.safeParse({
    email: formData.getAll(SUBSCRIBE_FIELDS.email),
    selection: formData.getAll(SUBSCRIBE_FIELDS.selection),
  });
  return parsed.success
    ? { kind: 'parsed', rawEmail: parsed.data.email, rawSelection: parsed.data.selection }
    : { kind: 'malformed' };
}
