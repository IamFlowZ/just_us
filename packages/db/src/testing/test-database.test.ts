import { describe, expect, it } from 'vitest';
import { TestDatabaseUnavailableError, UnsafeTestDatabaseError } from '../errors.js';
import {
  assertTestDatabaseName,
  connectTestDatabase,
  resolveTestDatabaseConnectionString,
} from './test-database.js';

const TEST_URL = 'postgres://justus:justus@localhost:5433/justus_test';
const DEV_URL = 'postgres://justus:justus@localhost:5433/justus';

describe('resolveTestDatabaseConnectionString with an injected environment (M1-09 A18)', () => {
  it('returns TEST_DATABASE_URL when it names a _test database', () => {
    expect(resolveTestDatabaseConnectionString({ TEST_DATABASE_URL: TEST_URL })).toBe(TEST_URL);
  });

  it.each([
    ['unset', {}],
    ['blank', { TEST_DATABASE_URL: '   ' }],
  ])('fails with TestDatabaseUnavailableError when it is %s', (_label, environment) => {
    expect(() => resolveTestDatabaseConnectionString(environment)).toThrow(
      TestDatabaseUnavailableError,
    );
    expect(() => resolveTestDatabaseConnectionString(environment)).toThrow(/just up/);
  });

  it('refuses a database whose name does not end in _test', () => {
    expect(() => resolveTestDatabaseConnectionString({ TEST_DATABASE_URL: DEV_URL })).toThrow(
      UnsafeTestDatabaseError,
    );
  });
});

describe('assertTestDatabaseName', () => {
  it('accepts a _test database and refuses any other', () => {
    expect(() => assertTestDatabaseName(TEST_URL)).not.toThrow();
    expect(() => assertTestDatabaseName(DEV_URL)).toThrow(UnsafeTestDatabaseError);
    expect(() =>
      assertTestDatabaseName('postgres://justus:justus@localhost:5433/justus_production'),
    ).toThrow(/must end with "_test"/);
  });
});

describe('connectTestDatabase', () => {
  it('refuses an injected non-test database before opening any connection', async () => {
    // Port 1 would refuse a connection; the name check fails first, so none is attempted.
    await expect(
      connectTestDatabase({ connectionString: 'postgres://justus:justus@localhost:1/justus' }),
    ).rejects.toBeInstanceOf(UnsafeTestDatabaseError);
  });
});
