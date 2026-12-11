/**
 * The web process's own environment. It never reads the owner's DATABASE_URL: the site reads
 * through the read-only login role named in WEB_DATABASE_URL.
 */
import { blankToUndefined, LOG_LEVELS, loadEnvironment, postgresUrlSecret } from '@just-us/shared';
import { z } from 'zod';

export const WEB_DATABASE_URL_VARIABLE = 'WEB_DATABASE_URL';

export const webEnvironmentSchema = z.object({
  WEB_DATABASE_URL: postgresUrlSecret(WEB_DATABASE_URL_VARIABLE),
  LOG_LEVEL: z.preprocess(blankToUndefined, z.enum(LOG_LEVELS).default('info')),
});

export type WebEnvironment = Readonly<z.output<typeof webEnvironmentSchema>>;

/** Parses the web environment (default `process.env`); throws EnvValidationError naming bad variables. */
export function loadWebEnvironment(
  source: Readonly<Record<string, string | undefined>> = process.env,
): WebEnvironment {
  return loadEnvironment(webEnvironmentSchema, source);
}
