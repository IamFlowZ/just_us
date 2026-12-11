import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { hasErrorCode, SHARED_ERROR_CODES } from '../errors/just-us-error.js';
import { blankToUndefined, POSTGRES_URL_PROBLEM, postgresUrlSecret } from './env-schema.js';
import { EnvValidationError, loadEnvironment } from './load-env.js';
import { isSecret } from './secret.js';

/** A schema shaped like a package-specific one (the web build's): its own URL and an optional level. */
const customSchema = z.object({
  CUSTOM_DATABASE_URL: postgresUrlSecret('CUSTOM_DATABASE_URL'),
  CUSTOM_LEVEL: z.preprocess(blankToUndefined, z.enum(['low', 'high']).default('low')),
});

const CUSTOM_URL = 'postgres://reader:reader-password@localhost:5433/justus';

function captureEnvironmentError(
  source: Readonly<Record<string, string | undefined>>,
): EnvValidationError {
  try {
    loadEnvironment(customSchema, source);
  } catch (error) {
    if (error instanceof EnvValidationError) {
      return error;
    }
    throw error;
  }
  throw new Error('expected loadEnvironment to throw');
}

describe('loadEnvironment: any object schema', () => {
  it('parses the schema’s own variables and ignores the rest, DATABASE_URL included', () => {
    const environment = loadEnvironment(customSchema, {
      CUSTOM_DATABASE_URL: CUSTOM_URL,
      CUSTOM_LEVEL: '',
      DATABASE_URL: undefined,
    });
    expect(isSecret(environment.CUSTOM_DATABASE_URL)).toBe(true);
    expect(environment.CUSTOM_DATABASE_URL.reveal()).toBe(CUSTOM_URL);
    expect(environment.CUSTOM_LEVEL).toBe('low');
    expect(Object.isFrozen(environment)).toBe(true);
  });

  it('names every bad variable in schema order, with the env error code', () => {
    const error = captureEnvironmentError({ CUSTOM_LEVEL: 'medium' });
    expect(hasErrorCode(error, SHARED_ERROR_CODES.ENV_INVALID)).toBe(true);
    expect(error.issues.map((issue) => issue.variable)).toEqual([
      'CUSTOM_DATABASE_URL',
      'CUSTOM_LEVEL',
    ]);
    expect(error.issues[0]?.problem).toBe('missing');
  });

  it('reports a non-postgres URL with the shared problem text and never echoes the value', () => {
    const value = 'mysql://reader:very-secret-password@localhost/justus';
    const error = captureEnvironmentError({ CUSTOM_DATABASE_URL: value });
    expect(error.issues).toEqual([
      { variable: 'CUSTOM_DATABASE_URL', problem: POSTGRES_URL_PROBLEM },
    ]);
    expect(error.message).not.toContain('very-secret-password');
    expect(JSON.stringify(error.context)).not.toContain('very-secret-password');
  });
});
