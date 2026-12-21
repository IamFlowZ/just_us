import { hasErrorCode, isJustUsError, JustUsError } from '@just-us/shared';
import { describe, expect, it } from 'vitest';
import {
  AdvisoryLockLostError,
  AdvisoryLockTimeoutError,
  ChildParentMismatchError,
  DATABASE_RESET_REFUSAL_REASONS,
  DatabaseConfigurationError,
  DatabaseResetRefusedError,
  DB_ERROR_CODES,
  DbError,
  type DbErrorCode,
  DuplicateKeyInBatchError,
  InvalidLoaderArgumentError,
  ScriptUsageError,
  TestDatabaseUnavailableError,
  TransactionRollbackFailedError,
  UnsafeTestDatabaseError,
  UpsertRowMissingError,
} from './errors.js';

describe('DuplicateKeyInBatchError', () => {
  it('is a DbError with a stable code that names the table and keys', () => {
    const error = new DuplicateKeyInBatchError('legislators', ['congress_gov:B001']);
    expect(error).toBeInstanceOf(DbError);
    expect(error.code).toBe(DB_ERROR_CODES.duplicateKeyInBatch);
    expect(error.message).toContain('"legislators"');
    expect(error.message).toContain('(congress_gov:B001)');
  });

  it('escapes control characters so the message never carries a NUL', () => {
    const error = new DuplicateKeyInBatchError('bills', ['a\u0000b', 'tab\there', 'del\u007f']);
    expect(error.message).not.toContain('\u0000');
    expect(error.message).not.toContain('\t');
    expect(error.message).not.toContain('\u007f');
    expect(error.message).toContain('(a\\u0000b, tab\\u0009here, del\\u007f)');
  });

  it('keeps the keys verbatim on the error object', () => {
    const error = new DuplicateKeyInBatchError('bills', ['a\u0000b']);
    expect(error.duplicateKeys).toEqual(['a\u0000b']);
  });
});

describe('DbError on the shared JustUsError base (M1-09 A11)', () => {
  const lockWait = { timeoutMillis: 200, lockName: 'the migration lock', remedy: 'wait for it' };
  const everyDbError: ReadonlyArray<readonly [string, DbError, DbErrorCode]> = [
    ['DatabaseConfigurationError', new DatabaseConfigurationError('bad url'), 'DB_CONFIGURATION'],
    [
      'InvalidLoaderArgumentError',
      new InvalidLoaderArgumentError('bad argument'),
      'DB_INVALID_LOADER_ARGUMENT',
    ],
    [
      'DuplicateKeyInBatchError',
      new DuplicateKeyInBatchError('bills', ['k']),
      'DB_DUPLICATE_KEY_IN_BATCH',
    ],
    [
      'ChildParentMismatchError',
      new ChildParentMismatchError('sponsorships', 'a', 'b'),
      'DB_CHILD_PARENT_MISMATCH',
    ],
    ['UpsertRowMissingError', new UpsertRowMissingError('bills', 'k'), 'DB_UPSERT_ROW_MISSING'],
    [
      'TestDatabaseUnavailableError',
      new TestDatabaseUnavailableError('down'),
      'DB_TEST_DATABASE_UNAVAILABLE',
    ],
    [
      'UnsafeTestDatabaseError',
      new UnsafeTestDatabaseError('justus', '_test'),
      'DB_UNSAFE_TEST_DATABASE',
    ],
    [
      'AdvisoryLockTimeoutError',
      new AdvisoryLockTimeoutError(7, lockWait, new Error('lock timeout')),
      'DB_ADVISORY_LOCK_TIMEOUT',
    ],
    [
      'DatabaseResetRefusedError',
      new DatabaseResetRefusedError('remote-host', 'DATABASE_URL', 'db.example.com:5432/justus'),
      'DB_RESET_REFUSED',
    ],
    [
      'ScriptUsageError',
      new ScriptUsageError('Unexpected argument', 'Usage: x'),
      'DB_SCRIPT_USAGE',
    ],
    [
      'AdvisoryLockLostError',
      new AdvisoryLockLostError(1, 'the migration lock', new Error('Connection terminated')),
      'DB_ADVISORY_LOCK_LOST',
    ],
    [
      'TransactionRollbackFailedError',
      new TransactionRollbackFailedError({
        original: new Error('terminating connection'),
        rollbackError: new Error('Connection terminated unexpectedly'),
      }),
      'DB_TRANSACTION_ROLLBACK_FAILED',
    ],
  ];

  it('covers every code in DB_ERROR_CODES', () => {
    expect(new Set(everyDbError.map(([, , code]) => code))).toEqual(
      new Set(Object.values(DB_ERROR_CODES)),
    );
  });

  it.each(everyDbError)(
    '%s is a JustUsError and a DbError, named after its class, with code %s',
    (name, error, code) => {
      expect(error).toBeInstanceOf(JustUsError);
      expect(error).toBeInstanceOf(DbError);
      expect(isJustUsError(error)).toBe(true);
      expect(hasErrorCode(error, code)).toBe(true);
      expect(error.name).toBe(name);
      expect(error.code).toBe(code);
      expect(Object.isFrozen(error.context)).toBe(true);
    },
  );

  it('keeps the cause when given, omits it otherwise, and defaults the context to {}', () => {
    const cause = new Error('connect ECONNREFUSED');
    const withCause = new DatabaseConfigurationError('bad url', { cause });
    expect(withCause.cause).toBe(cause);
    expect(withCause.context).toEqual({});
    expect('cause' in new DatabaseConfigurationError('bad url')).toBe(false);
    expect(
      new DbError(DB_ERROR_CODES.configuration, 'm', { context: { table: 'x' } }).context,
    ).toEqual({ table: 'x' });
  });
});

describe('AdvisoryLockTimeoutError', () => {
  it('names the lock, its key, the wait in seconds and the remedy, and keeps the 55P03 error', () => {
    const lockTimeout = Object.assign(new Error('canceling statement due to lock timeout'), {
      code: '55P03',
    });
    const error = new AdvisoryLockTimeoutError(
      726_020_002,
      {
        timeoutMillis: 100_000,
        lockName: 'the test-database lock on localhost:5433/justus_test',
        remedy: 'another test file holds it; give each worktree its own test database',
      },
      lockTimeout,
    );

    expect(error.message).toBe(
      'Timed out after 100 s waiting for the test-database lock on localhost:5433/justus_test (advisory lock 726020002): another test file holds it; give each worktree its own test database',
    );
    expect(error.cause).toBe(lockTimeout);
    expect(error.lockKey).toBe(726_020_002);
    expect(error.timeoutMillis).toBe(100_000);
    expect(error.context).toEqual({ lockKey: 726_020_002, timeoutMillis: 100_000 });
  });

  it('reports sub-second waits as fractions of a second', () => {
    const error = new AdvisoryLockTimeoutError(
      1,
      { timeoutMillis: 200, lockName: 'the migration lock', remedy: 'r' },
      undefined,
    );
    expect(error.message).toContain('Timed out after 0.2 s waiting for the migration lock');
  });
});

describe('DatabaseResetRefusedError', () => {
  it.each(DATABASE_RESET_REFUSAL_REASONS)(
    'carries reason %s and the credential-free description',
    (reason) => {
      const error = new DatabaseResetRefusedError(
        reason,
        'TEST_DATABASE_URL',
        'localhost:5433/x_production',
      );
      expect(error.reason).toBe(reason);
      expect(error.databaseDescription).toBe('localhost:5433/x_production');
      expect(error.message).toMatch(
        /^Refusing to reset TEST_DATABASE_URL \(localhost:5433\/x_production\): /,
      );
    },
  );

  it('explains a remote host and a protected name differently', () => {
    expect(
      new DatabaseResetRefusedError('remote-host', 'DATABASE_URL', 'db.example.com:5432/justus')
        .message,
    ).toBe(
      'Refusing to reset DATABASE_URL (db.example.com:5432/justus): it is not on this machine. db-reset only resets local databases (localhost, 127.0.0.1, ::1, or a Unix socket); pass --i-know-this-is-remote to reset a remote one.',
    );
    expect(
      new DatabaseResetRefusedError(
        'protected-name',
        'DATABASE_URL',
        'localhost:5433/justus_production',
      ).message,
    ).toBe(
      'Refusing to reset DATABASE_URL (localhost:5433/justus_production): databases named *_production are never reset. Drop it by hand if you really mean to.',
    );
  });
});

describe('ScriptUsageError', () => {
  it('ends its message with the usage line', () => {
    const error = new ScriptUsageError(
      'db-reset does not accept "--force"',
      'Usage: just db-reset [--i-know-this-is-remote]',
    );
    expect(error.message.split('\n')).toEqual([
      'db-reset does not accept "--force"',
      'Usage: just db-reset [--i-know-this-is-remote]',
    ]);
  });
});
