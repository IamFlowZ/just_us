/** The one way an e-mail address enters our code: parsed at the boundary and held in a Secret. */
import { createSecret, err, ok, type Result, type Secret } from '@just-us/shared';
import { z } from 'zod';

export type EmailAddress = Secret<'email address'>;

export const EMAIL_ADDRESS_PROBLEMS = ['empty', 'too-long', 'invalid'] as const;
export type EmailAddressProblem = (typeof EMAIL_ADDRESS_PROBLEMS)[number];

/** RFC 5321's longest path, and Postmark's own limit per recipient. */
export const EMAIL_ADDRESS_MAX_CHARACTERS = 254;
/** RFC 5321's longest part before the @. */
export const EMAIL_LOCAL_PART_MAX_CHARACTERS = 64;

/** One plain address: no display name, no comma, so it can never become two recipients. */
const emailSchema = z.email();

/**
 * Trims and checks one address. The case is kept as typed: the part before the @ belongs to the
 * receiving server. Comparisons use `lower(email)`, as the unique index does.
 */
export function parseEmailAddress(raw: string): Result<EmailAddress, EmailAddressProblem> {
  const value = raw.trim();
  if (value === '') {
    return err('empty');
  }
  // Length first, so the pattern never runs over a long input.
  if (
    value.length > EMAIL_ADDRESS_MAX_CHARACTERS ||
    value.lastIndexOf('@') > EMAIL_LOCAL_PART_MAX_CHARACTERS
  ) {
    return err('too-long');
  }
  return emailSchema.safeParse(value).success
    ? ok(createSecret('email address', value))
    : err('invalid');
}
