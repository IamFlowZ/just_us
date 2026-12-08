import { describe, expect, it } from 'vitest';
import { parseDatabaseConnectionString } from './database-admin.js';
import { DatabaseResetRefusedError, ScriptUsageError } from './errors.js';
import {
  assertDatabaseResettable,
  PROTECTED_DATABASE_NAME_SUFFIX,
  parseResetArguments,
  RESET_REMOTE_FLAG,
  RESET_USAGE,
  type ResetArguments,
} from './reset-guard.js';

const WITHOUT_FLAG: ResetArguments = { allowRemote: false };
const WITH_FLAG: ResetArguments = { allowRemote: true };

/** The refusal reason, or 'allowed' when the guard lets the database through. */
function decide(connectionString: string, resetArguments: ResetArguments): string {
  try {
    assertDatabaseResettable(
      parseDatabaseConnectionString(connectionString),
      'DATABASE_URL',
      resetArguments,
    );
    return 'allowed';
  } catch (error) {
    if (error instanceof DatabaseResetRefusedError) {
      return error.reason;
    }
    throw error;
  }
}

describe('parseResetArguments (plain parsing, M1-09 Q5)', () => {
  it('accepts nothing or the remote flag', () => {
    expect(parseResetArguments([])).toEqual({ allowRemote: false });
    expect(parseResetArguments([RESET_REMOTE_FLAG])).toEqual({ allowRemote: true });
  });

  it.each([
    [['--force'], 'db-reset does not accept "--force"'],
    [[RESET_REMOTE_FLAG, RESET_REMOTE_FLAG], 'db-reset takes --i-know-this-is-remote at most once'],
    [[RESET_REMOTE_FLAG, 'now'], 'db-reset takes --i-know-this-is-remote at most once'],
    [['--I-KNOW-THIS-IS-REMOTE'], 'db-reset does not accept "--I-KNOW-THIS-IS-REMOTE"'],
  ])('rejects %j, ending with the usage line', (argv, problem) => {
    expect(() => parseResetArguments(argv)).toThrow(ScriptUsageError);
    expect(() => parseResetArguments(argv)).toThrow(problem);
    expect(() => parseResetArguments(argv)).toThrow(`\n${RESET_USAGE}`);
  });
});

describe('assertDatabaseResettable (M1-09 A12, Q4)', () => {
  it.each([
    ['local by name', 'postgres://justus:justus@localhost:5433/justus', 'allowed', 'allowed'],
    [
      'local by IPv4 loopback',
      'postgres://justus:justus@127.0.0.1:5433/justus_test',
      'allowed',
      'allowed',
    ],
    ['local by IPv6 loopback', 'postgres://justus:justus@[::1]:5433/justus', 'allowed', 'allowed'],
    ['a Unix socket', 'postgres://justus@%2Fvar%2Frun%2Fpostgresql/justus', 'allowed', 'allowed'],
    ['remote', 'postgres://u:p@db.example.com:5432/justus', 'remote-host', 'allowed'],
    [
      'remote through the host parameter',
      'postgres://u:p@localhost:5433/justus?host=db.example.com',
      'remote-host',
      'allowed',
    ],
    [
      'a local *_production',
      'postgres://justus:justus@localhost:5433/justus_production',
      'protected-name',
      'protected-name',
    ],
    [
      'a remote *_production',
      'postgres://u:p@db.example.com:5432/justus_production',
      'protected-name',
      'protected-name',
    ],
    [
      '*_PRODUCTION in another case',
      'postgres://justus:justus@localhost:5433/JUSTUS_PRODUCTION',
      'protected-name',
      'protected-name',
    ],
  ])('%s: %s → %s without the flag, %s with it', (_label, connectionString, without, withFlag) => {
    expect(decide(connectionString, WITHOUT_FLAG)).toBe(without);
    expect(decide(connectionString, WITH_FLAG)).toBe(withFlag);
  });

  it('names the variable and the credential-free description, and tells how to override a remote host', () => {
    const refusal = (() => {
      try {
        assertDatabaseResettable(
          parseDatabaseConnectionString('postgres://admin:s3cret@db.example.com:5432/justus'),
          'TEST_DATABASE_URL',
          WITHOUT_FLAG,
        );
      } catch (error) {
        return error;
      }
      return undefined;
    })();

    expect(refusal).toBeInstanceOf(DatabaseResetRefusedError);
    const message = (refusal as DatabaseResetRefusedError).message;
    expect(message).toMatch(
      /^Refusing to reset TEST_DATABASE_URL \(db\.example\.com:5432\/justus\): /,
    );
    expect(message).toContain(RESET_REMOTE_FLAG);
    expect(message).not.toContain('s3cret');
    expect(message).not.toContain('admin');
  });

  it('says a production-named database is never reset (the suffix in the message stays in step)', () => {
    expect(() =>
      assertDatabaseResettable(
        parseDatabaseConnectionString('postgres://justus:justus@localhost:5433/justus_production'),
        'DATABASE_URL',
        WITH_FLAG,
      ),
    ).toThrow(`databases named *${PROTECTED_DATABASE_NAME_SUFFIX} are never reset`);
  });
});

describe('assertDatabaseResettable on a URL without a host (M1-09 review)', () => {
  it('refuses it when PGHOST names another machine, and allows it when PGHOST is local or unset', () => {
    const refusal = (environment: Readonly<Record<string, string>>): string => {
      try {
        assertDatabaseResettable(
          parseDatabaseConnectionString('postgres:///justus', environment),
          'DATABASE_URL',
          WITHOUT_FLAG,
        );
        return 'allowed';
      } catch (error) {
        return error instanceof DatabaseResetRefusedError ? error.reason : 'other';
      }
    };
    expect(refusal({ PGHOST: 'db.example.com' })).toBe('remote-host');
    expect(refusal({ PGHOST: 'localhost' })).toBe('allowed');
    expect(refusal({})).toBe('allowed');
  });
});
