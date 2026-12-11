import { EnvValidationError, hasErrorCode, SHARED_ERROR_CODES } from '@just-us/shared';
import { describe, expect, it } from 'vitest';
import { loadWebEnvironment, WEB_DATABASE_URL_VARIABLE } from './web-environment.js';

const WEB_URL = 'postgres://justus_web:local-web-password@localhost:5433/justus';

function captureError(source: Readonly<Record<string, string | undefined>>): EnvValidationError {
  try {
    loadWebEnvironment(source);
  } catch (error) {
    if (error instanceof EnvValidationError) {
      return error;
    }
    throw error;
  }
  throw new Error('expected loadWebEnvironment to throw');
}

describe('loadWebEnvironment', () => {
  it('needs only WEB_DATABASE_URL: the owner’s DATABASE_URL is not required', () => {
    const environment = loadWebEnvironment({ WEB_DATABASE_URL: WEB_URL });
    expect(environment.WEB_DATABASE_URL.reveal()).toBe(WEB_URL);
    expect(environment.LOG_LEVEL).toBe('info');
    expect(Object.keys(environment)).not.toContain('DATABASE_URL');
  });

  it('throws ENV_INVALID naming a missing WEB_DATABASE_URL', () => {
    const error = captureError({ DATABASE_URL: 'postgres://justus:justus@localhost:5433/justus' });
    expect(hasErrorCode(error, SHARED_ERROR_CODES.ENV_INVALID)).toBe(true);
    expect(error.issues).toEqual([{ variable: WEB_DATABASE_URL_VARIABLE, problem: 'missing' }]);
  });

  it('never puts the value of a malformed URL in the error', () => {
    const error = captureError({
      WEB_DATABASE_URL: 'http://justus_web:leaky-password@localhost/x',
    });
    expect(error.message).toContain(WEB_DATABASE_URL_VARIABLE);
    expect(error.message).not.toContain('leaky-password');
    expect(JSON.stringify(error.context)).not.toContain('leaky-password');
  });

  it('keeps the URL a Secret: it does not serialise', () => {
    const environment = loadWebEnvironment({ WEB_DATABASE_URL: WEB_URL });
    expect(JSON.stringify(environment)).not.toContain('local-web-password');
    expect(String(environment.WEB_DATABASE_URL)).not.toContain('local-web-password');
  });
});
