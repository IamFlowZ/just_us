/**
 * The web process's mail variables (web.env). All or nothing: none set means mail is off, and only some
 * set is a configuration mistake that must be loud (M4-02 §7.1).
 */
import { postmarkServerTokenSchema } from '@just-us/mail';
import {
  blankToUndefined,
  createSecret,
  loadEnvironment,
  postgresUrlSecret,
  type Secret,
} from '@just-us/shared';
import { z } from 'zod';
import { MailEnvironmentPartialError } from './errors.js';

/** Shortest accepted webhook password and form secret. just-us-write-secrets makes 64 characters. */
const MIN_WEBHOOK_PASSWORD_CHARACTERS = 16;
const MIN_FORM_SECRET_BYTES = 32;

/** Basic auth splits at the first colon, so a user name cannot hold one. */
const WEBHOOK_USERNAME_PATTERN = /^[\x21-\x39\x3b-\x7e]+$/;
const VISIBLE_ASCII_PATTERN = /^[\x21-\x7e]+$/;

const mailEnvironmentSchema = z.object({
  POSTMARK_SERVER_TOKEN: postmarkServerTokenSchema,
  POSTMARK_WEBHOOK_USERNAME: z
    .string()
    .regex(WEBHOOK_USERNAME_PATTERN, 'must be visible ASCII characters without a colon')
    .transform(
      (value): Secret<'POSTMARK_WEBHOOK_USERNAME'> =>
        createSecret('POSTMARK_WEBHOOK_USERNAME', value),
    ),
  POSTMARK_WEBHOOK_PASSWORD: z
    .string()
    .min(MIN_WEBHOOK_PASSWORD_CHARACTERS)
    .regex(VISIBLE_ASCII_PATTERN, 'must be visible ASCII characters without spaces')
    .transform(
      (value): Secret<'POSTMARK_WEBHOOK_PASSWORD'> =>
        createSecret('POSTMARK_WEBHOOK_PASSWORD', value),
    ),
  SUBSCRIBE_DATABASE_URL: postgresUrlSecret('SUBSCRIBE_DATABASE_URL'),
  SUBSCRIBE_FORM_SECRET: z
    .string()
    .refine((value) => Buffer.byteLength(value, 'utf8') >= MIN_FORM_SECRET_BYTES, {
      error: `must be at least ${MIN_FORM_SECRET_BYTES} bytes`,
    })
    .transform(
      (value): Secret<'SUBSCRIBE_FORM_SECRET'> => createSecret('SUBSCRIBE_FORM_SECRET', value),
    ),
});

export type MailEnvironment = Readonly<z.output<typeof mailEnvironmentSchema>>;

export const MAIL_ENVIRONMENT_VARIABLES = Object.keys(
  mailEnvironmentSchema.shape,
) as readonly (keyof MailEnvironment)[];

/**
 * Null when none of the variables is set (blank counts as unset). Throws MailEnvironmentPartialError when
 * only some are, and EnvValidationError when one is invalid. Both name the variables and never a value.
 */
export function loadMailEnvironment(
  source: Readonly<Record<string, string | undefined>> = process.env,
): MailEnvironment | null {
  const values = Object.fromEntries(
    MAIL_ENVIRONMENT_VARIABLES.map((name) => [name, blankToUndefined(source[name])] as const),
  ) as Readonly<Record<string, string | undefined>>;
  const missing = MAIL_ENVIRONMENT_VARIABLES.filter((name) => values[name] === undefined);
  if (missing.length === MAIL_ENVIRONMENT_VARIABLES.length) {
    return null;
  }
  if (missing.length > 0) {
    throw new MailEnvironmentPartialError(missing);
  }
  return loadEnvironment(mailEnvironmentSchema, values);
}
