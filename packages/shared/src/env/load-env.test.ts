import { inspect } from 'node:util';
import { describe, expect, it } from 'vitest';
import { hasErrorCode, SHARED_ERROR_CODES } from '../errors/just-us-error.js';
import { EnvValidationError, loadEnv } from './load-env.js';
import { isSecret } from './secret.js';

const VALID_SOURCE = {
  DATABASE_URL: 'postgres://justus:justus@localhost:5433/justus',
  TEST_DATABASE_URL: 'postgres://justus:justus@localhost:5433/justus_test',
  CONGRESS_API_KEY: 'congress-key-value',
  OPENSTATES_API_KEY: 'openstates-key-value',
  ANTHROPIC_API_KEY: '',
  LOG_LEVEL: 'debug',
} as const;

function captureEnvError(source: Readonly<Record<string, string | undefined>>): EnvValidationError {
  try {
    loadEnv(source);
  } catch (error) {
    if (error instanceof EnvValidationError) {
      return error;
    }
    throw error;
  }
  throw new Error('expected loadEnv to throw');
}

describe('loadEnv: failures name every bad variable', () => {
  it('reports the one required variable of an empty source as missing', () => {
    const error = captureEnvError({});
    expect(hasErrorCode(error, SHARED_ERROR_CODES.ENV_INVALID)).toBe(true);
    expect(error.issues).toEqual([{ variable: 'DATABASE_URL', problem: 'missing' }]);
    expect(error.message).toBe(
      [
        'Invalid environment (1 problem). Copy .env.example to .env and fill in:',
        '  - DATABASE_URL: missing',
      ].join('\n'),
    );
    expect(error.context).toEqual({ variables: ['DATABASE_URL'] });
  });

  it('names every invalid variable, one line each, in schema order, and nothing else', () => {
    const error = captureEnvError({
      ...VALID_SOURCE,
      LOG_LEVEL: 'loud',
      DATABASE_URL: 'mysql://root@localhost/justus',
    });
    expect(error.issues.map((issue) => issue.variable)).toEqual(['DATABASE_URL', 'LOG_LEVEL']);
    expect(error.issues[0]?.problem).toBe('must be a postgres:// URL');
    expect(error.issues[1]?.problem).toBe(
      'Invalid option: expected one of "fatal"|"error"|"warn"|"info"|"debug"|"trace"|"silent"',
    );
    const lines = error.message.split('\n');
    expect(lines).toHaveLength(3);
    expect(lines[0]).toBe(
      'Invalid environment (2 problems). Copy .env.example to .env and fill in:',
    );
    expect(lines[1]).toBe('  - DATABASE_URL: must be a postgres:// URL');
    expect(lines[2]).toMatch(/^ {2}- LOG_LEVEL: Invalid option/);
  });

  it('collects missing, blank-required and invalid problems together', () => {
    const error = captureEnvError({ TEST_DATABASE_URL: 'http://localhost/x', LOG_LEVEL: 'loud' });
    expect(error.issues).toEqual([
      { variable: 'DATABASE_URL', problem: 'missing' },
      { variable: 'TEST_DATABASE_URL', problem: 'must be a postgres:// URL' },
      {
        variable: 'LOG_LEVEL',
        problem:
          'Invalid option: expected one of "fatal"|"error"|"warn"|"info"|"debug"|"trace"|"silent"',
      },
    ]);
    const blankRequired = captureEnvError({ ...VALID_SOURCE, DATABASE_URL: '   ' });
    expect(blankRequired.issues).toEqual([
      { variable: 'DATABASE_URL', problem: 'must not be empty' },
    ]);
  });

  it('never puts a value into the error message or context', () => {
    const error = captureEnvError({
      ...VALID_SOURCE,
      DATABASE_URL: 'mysql://root:hunter2@localhost/justus',
    });
    expect(error.message).not.toContain('hunter2');
    expect(JSON.stringify(error.context)).not.toContain('hunter2');
  });
});

describe('loadEnv: successful parses', () => {
  it('wraps URLs and keys in Secrets, applies defaults and freezes the result', () => {
    const env = loadEnv(VALID_SOURCE);
    expect(Object.isFrozen(env)).toBe(true);
    expect(isSecret(env.DATABASE_URL)).toBe(true);
    expect(env.DATABASE_URL.reveal()).toBe(VALID_SOURCE.DATABASE_URL);
    expect(env.TEST_DATABASE_URL?.reveal()).toBe(VALID_SOURCE.TEST_DATABASE_URL);
    expect(env.CONGRESS_API_KEY?.reveal()).toBe('congress-key-value');
    expect(env.OPENSTATES_API_KEY?.reveal()).toBe('openstates-key-value');
    expect(env.LOG_LEVEL).toBe('debug');
    const printed = `${JSON.stringify(env)} ${inspect(env)}`;
    for (const value of ['congress-key-value', 'openstates-key-value', 'justus:justus']) {
      expect(printed).not.toContain(value);
    }
  });

  it('treats blank or absent optional variables (every API key) as undefined', () => {
    const env = loadEnv({
      DATABASE_URL: VALID_SOURCE.DATABASE_URL,
      TEST_DATABASE_URL: '',
      CONGRESS_API_KEY: '',
      OPENSTATES_API_KEY: '  ',
      LOG_LEVEL: '',
    });
    expect(env.TEST_DATABASE_URL).toBeUndefined();
    expect(env.CONGRESS_API_KEY).toBeUndefined();
    expect(env.OPENSTATES_API_KEY).toBeUndefined();
    expect(env.ANTHROPIC_API_KEY).toBeUndefined();
    expect(env.LOG_LEVEL).toBe('info');
  });

  it('accepts postgresql:// and ignores unknown variables', () => {
    const env = loadEnv({
      DATABASE_URL: 'postgresql://justus@localhost/justus',
      HOME: '/Users/someone',
      PATH: '/usr/bin',
    });
    expect(env.DATABASE_URL.reveal()).toBe('postgresql://justus@localhost/justus');
    expect(Object.keys(env)).not.toContain('HOME');
  });
});
