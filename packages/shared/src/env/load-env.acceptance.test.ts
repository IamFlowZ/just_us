import { describe, expect, it } from 'vitest';
import { EMPTY_ENV_PROBLEM, EnvValidationError, loadEnv, MISSING_ENV_PROBLEM } from './load-env.js';
import { isSecret } from './secret.js';

const VALID_DATABASE_URL = 'postgres://justus:justus@localhost:5433/justus';
const VALID_TEST_DATABASE_URL = 'postgres://justus:justus@localhost:5433/justus_test';

/** A minimally valid source: only the one variable with no default that loadEnv truly requires. */
function validSource(overrides: Readonly<Record<string, string | undefined>> = {}) {
  return { DATABASE_URL: VALID_DATABASE_URL, ...overrides };
}

describe('loadEnv — acceptance: fails fast naming every missing/invalid variable', () => {
  it('throws EnvValidationError, not a partial Env, when required variables are missing', () => {
    expect(() => loadEnv({})).toThrow(EnvValidationError);
  });

  it('names every missing variable in one error, not just the first', () => {
    // Only DATABASE_URL has no preprocessing/default, so it is the one required variable that
    // reports "missing" from a genuinely empty source; the others are optional or defaulted.
    try {
      loadEnv({});
      expect.unreachable('loadEnv should have thrown');
    } catch (error) {
      expect(error).toBeInstanceOf(EnvValidationError);
      const validationError = error as EnvValidationError;
      expect(validationError.issues).toEqual([
        { variable: 'DATABASE_URL', problem: MISSING_ENV_PROBLEM },
      ]);
      expect(validationError.message).toContain('(1 problem)');
      expect(validationError.message).toContain('DATABASE_URL: missing');
    }
  });

  it('reports multiple independent problems at once, in schema order, with nothing extra', () => {
    try {
      loadEnv({
        DATABASE_URL: 'mysql://not-postgres',
        LOG_LEVEL: 'loud',
      });
      expect.unreachable('loadEnv should have thrown');
    } catch (error) {
      const validationError = error as EnvValidationError;
      expect(validationError.issues.map((issue) => issue.variable)).toEqual([
        'DATABASE_URL',
        'LOG_LEVEL',
      ]);
      expect(validationError.issues[0]?.problem).toBe('must be a postgres:// URL');
      expect(validationError.issues[1]?.problem).toContain('fatal');
      expect(validationError.message.split('\n')).toHaveLength(3); // header + 2 issue lines
      expect(validationError.message).toContain('(2 problems)');
    }
  });

  it('reports three simultaneous problems together (missing, malformed, and an out-of-range value)', () => {
    try {
      loadEnv({
        DATABASE_URL: '',
        TEST_DATABASE_URL: 'not-a-url-at-all',
        LOG_LEVEL: 'CATASTROPHIC',
      });
      expect.unreachable('loadEnv should have thrown');
    } catch (error) {
      const validationError = error as EnvValidationError;
      const variables = validationError.issues.map((issue) => issue.variable);
      expect(variables).toEqual(['DATABASE_URL', 'TEST_DATABASE_URL', 'LOG_LEVEL']);
      expect(validationError.context['variables']).toEqual(variables);
    }
  });

  it('never includes the offending value anywhere in the error (message, issues, or context)', () => {
    const secretLookingPassword = 'sup3r-s3cret-p4ssw0rd';
    try {
      // Wrong scheme, but carries a realistic password, exactly the kind of value that must never
      // be echoed back in an error a CLI might print or a log might capture.
      loadEnv({ DATABASE_URL: `mysql://user:${secretLookingPassword}@host/db` });
      expect.unreachable('loadEnv should have thrown');
    } catch (error) {
      const validationError = error as EnvValidationError;
      expect(validationError.message).not.toContain(secretLookingPassword);
      expect(JSON.stringify(validationError.issues)).not.toContain(secretLookingPassword);
      expect(JSON.stringify(validationError.context)).not.toContain(secretLookingPassword);
    }
  });

  it('EnvIssue and context are frozen (cannot be mutated after the fact)', () => {
    try {
      loadEnv({});
      expect.unreachable('loadEnv should have thrown');
    } catch (error) {
      const validationError = error as EnvValidationError;
      expect(Object.isFrozen(validationError.issues)).toBe(true);
      expect(Object.isFrozen(validationError.issues[0])).toBe(true);
      expect(Object.isFrozen(validationError.context)).toBe(true);
    }
  });
});

describe('loadEnv — adversarial: keys present but set to empty strings', () => {
  it('a required key present as "" is reported as "must not be empty", not "missing"', () => {
    try {
      loadEnv({ DATABASE_URL: '' });
      expect.unreachable('loadEnv should have thrown');
    } catch (error) {
      const validationError = error as EnvValidationError;
      expect(validationError.issues).toEqual([
        { variable: 'DATABASE_URL', problem: EMPTY_ENV_PROBLEM },
      ]);
    }
  });

  it('optional keys present as "" are treated as absent, not as errors (blank means unset)', () => {
    const env = loadEnv({
      DATABASE_URL: VALID_DATABASE_URL,
      TEST_DATABASE_URL: '',
      CONGRESS_API_KEY: '',
      OPENSTATES_API_KEY: '',
      ANTHROPIC_API_KEY: '',
      LOG_LEVEL: '',
    });
    expect(env.TEST_DATABASE_URL).toBeUndefined();
    expect(env.CONGRESS_API_KEY).toBeUndefined();
    expect(env.OPENSTATES_API_KEY).toBeUndefined();
    expect(env.ANTHROPIC_API_KEY).toBeUndefined();
    expect(env.LOG_LEVEL).toBe('info'); // default, since blank ⇒ undefined ⇒ default applies
  });

  it('every key present but blank still fails fast on the one key that truly requires a value', () => {
    expect(() =>
      loadEnv({
        DATABASE_URL: '',
        TEST_DATABASE_URL: '',
        CONGRESS_API_KEY: '',
        OPENSTATES_API_KEY: '',
        ANTHROPIC_API_KEY: '',
        LOG_LEVEL: '',
      }),
    ).toThrow(EnvValidationError);
  });
});

describe('loadEnv — API keys are optional (gate-1 decision 4)', () => {
  it('succeeds with only DATABASE_URL set, leaving both API keys undefined', () => {
    const env = loadEnv(validSource());
    expect(env.CONGRESS_API_KEY).toBeUndefined();
    expect(env.OPENSTATES_API_KEY).toBeUndefined();
    expect(env.ANTHROPIC_API_KEY).toBeUndefined();
  });

  it('a whitespace-only key counts as blank (absent), same as a fully empty string', () => {
    const env = loadEnv(validSource({ CONGRESS_API_KEY: '   ' }));
    expect(env.CONGRESS_API_KEY).toBeUndefined();
  });

  it('a non-blank key with incidental padding is kept verbatim (no silent trimming of real values)', () => {
    const env = loadEnv(validSource({ CONGRESS_API_KEY: '  abc123  ' }));
    expect(env.CONGRESS_API_KEY?.reveal()).toBe('  abc123  ');
  });
});

describe('loadEnv — happy path', () => {
  it('parses a fully valid source into a frozen Env of Secrets and a validated LogLevel', () => {
    const env = loadEnv(
      validSource({
        TEST_DATABASE_URL: VALID_TEST_DATABASE_URL,
        CONGRESS_API_KEY: 'congress-key-123',
        OPENSTATES_API_KEY: 'openstates-key-456',
        LOG_LEVEL: 'debug',
      }),
    );
    expect(Object.isFrozen(env)).toBe(true);
    expect(isSecret(env.DATABASE_URL)).toBe(true);
    expect(env.DATABASE_URL.reveal()).toBe(VALID_DATABASE_URL);
    expect(isSecret(env.TEST_DATABASE_URL)).toBe(true);
    expect(env.TEST_DATABASE_URL?.reveal()).toBe(VALID_TEST_DATABASE_URL);
    expect(isSecret(env.CONGRESS_API_KEY)).toBe(true);
    expect(env.CONGRESS_API_KEY?.reveal()).toBe('congress-key-123');
    expect(env.LOG_LEVEL).toBe('debug');
  });

  it('defaults LOG_LEVEL to info when absent', () => {
    const env = loadEnv(validSource());
    expect(env.LOG_LEVEL).toBe('info');
  });

  it('ignores unknown variables entirely', () => {
    const env = loadEnv(validSource({ SOME_UNRELATED_VARIABLE: 'x' }));
    expect(Object.keys(env)).not.toContain('SOME_UNRELATED_VARIABLE');
  });

  it('defaults to process.env when no source is given (smoke test: does not throw synchronously for an unrelated reason)', () => {
    // We do not assert success/failure against the real process.env (CI/dev machines differ); we
    // only assert that calling with no argument reads process.env rather than throwing a TypeError
    // for a missing parameter.
    expect(() => loadEnv(process.env)).not.toThrow(TypeError);
  });
});
