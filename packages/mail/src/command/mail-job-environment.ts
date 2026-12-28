/** The jobs container's mail variables (jobs.env). Blank means unset, as everywhere. */
import {
  blankToUndefined,
  createSecret,
  LOG_LEVELS,
  postgresUrlSecret,
  type Secret,
} from '@just-us/shared';
import { z } from 'zod';
import {
  POSTMARK_BROADCAST_STREAM_DEFAULT,
  POSTMARK_TRANSACTIONAL_STREAM,
  type PostmarkStreamIds,
} from '../mail-settings.js';

/** Visible ASCII: a stray newline would otherwise fail inside fetch, in an error that quotes the header. */
const VISIBLE_ASCII = /^[\x21-\x7e]+$/;
const STREAM_ID_PATTERN = /^[a-z0-9][a-z0-9_-]{0,49}$/i;

/** POSTMARK_SERVER_TOKEN as a Secret; shared with the web's own mail environment. */
export const postmarkServerTokenSchema = z
  .string()
  .regex(VISIBLE_ASCII, 'must be visible ASCII characters without spaces')
  .transform(
    (value): Secret<'POSTMARK_SERVER_TOKEN'> => createSecret('POSTMARK_SERVER_TOKEN', value),
  );

export const mailJobEnvironmentSchema = z.object({
  DATABASE_URL: postgresUrlSecret('DATABASE_URL'),
  /** Unset: mail is off, and the reconcile has nothing to ask. */
  POSTMARK_SERVER_TOKEN: z.preprocess(blankToUndefined, postmarkServerTokenSchema.optional()),
  POSTMARK_BROADCAST_STREAM: z.preprocess(
    blankToUndefined,
    z
      .string()
      .regex(STREAM_ID_PATTERN, 'must be a Postmark stream id')
      .default(POSTMARK_BROADCAST_STREAM_DEFAULT),
  ),
  /** `true` once rollout step 5 has checked the message search; until then reconcile fails no send. */
  POSTMARK_SEARCH_VERIFIED: z.preprocess(
    blankToUndefined,
    z
      .enum(['true', 'false'])
      .default('false')
      .transform((value) => value === 'true'),
  ),
  LOG_LEVEL: z.preprocess(blankToUndefined, z.enum(LOG_LEVELS).default('info')),
});
export type MailJobEnvironment = Readonly<z.output<typeof mailJobEnvironmentSchema>>;

export function toPostmarkStreamIds(broadcastStreamId: string): PostmarkStreamIds {
  return { transactional: POSTMARK_TRANSACTIONAL_STREAM, broadcast: broadcastStreamId };
}
