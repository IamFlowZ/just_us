import { z } from 'zod';
import { LOG_LEVELS } from '../logging/log-level.js';
import { createSecret, type Secret } from './secret.js';

/** `just` loads .env, so unset keys arrive as '' (see .env.example); blank means absent. */
export const blankToUndefined = (value: unknown): unknown =>
  typeof value === 'string' && value.trim() === '' ? undefined : value;

/** zod message for a malformed database URL; also what `loadEnv` reports for it. */
export const POSTGRES_URL_PROBLEM = 'must be a postgres:// URL' as const;

const postgresUrl = z.url({ protocol: /^postgres(ql)?$/, error: POSTGRES_URL_PROBLEM });

/**
 * A required postgres:// URL that becomes an opaque {@link Secret} labelled with the variable name.
 * Reused by package-specific environment schemas (the web's WEB_DATABASE_URL).
 */
export const postgresUrlSecret = <Label extends string>(label: Label) =>
  postgresUrl.transform((value): Secret<Label> => createSecret(label, value));

const secretString = <Label extends string>(label: Label) =>
  z
    .string()
    .min(1, 'must not be empty')
    .transform((value): Secret<Label> => createSecret(label, value));

/**
 * Every environment variable the project reads. Database URLs and API keys become opaque
 * {@link Secret}s. API keys are optional here (gate-1 decision): each source client fails fast at
 * construction with a typed error naming its missing key, so `just lookup` runs without them.
 */
export const envSchema = z.object({
  DATABASE_URL: postgresUrlSecret('DATABASE_URL'),
  TEST_DATABASE_URL: z.preprocess(
    blankToUndefined,
    postgresUrlSecret('TEST_DATABASE_URL').optional(),
  ),
  CONGRESS_API_KEY: z.preprocess(blankToUndefined, secretString('CONGRESS_API_KEY').optional()),
  OPENSTATES_API_KEY: z.preprocess(blankToUndefined, secretString('OPENSTATES_API_KEY').optional()),
  ANTHROPIC_API_KEY: z.preprocess(blankToUndefined, secretString('ANTHROPIC_API_KEY').optional()),
  LOG_LEVEL: z.preprocess(blankToUndefined, z.enum(LOG_LEVELS).default('info')),
});

/** Names of the variables in {@link envSchema}, in schema order. */
export type EnvVariableName = keyof typeof envSchema.shape;

/**
 * `{ DATABASE_URL: Secret<'DATABASE_URL'>; TEST_DATABASE_URL?: Secret | undefined;
 * CONGRESS_API_KEY?: Secret | undefined; OPENSTATES_API_KEY?: …; ANTHROPIC_API_KEY?: …; LOG_LEVEL: LogLevel }`
 */
export type Env = Readonly<z.output<typeof envSchema>>;
