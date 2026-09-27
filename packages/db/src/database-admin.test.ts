import { describe, expect, it } from 'vitest';
import {
  describeConnectionString,
  isSameDatabase,
  parseDatabaseConnectionString,
  quotePostgresIdentifier,
} from './database-admin.js';
import { DatabaseConfigurationError } from './errors.js';

describe('parseDatabaseConnectionString', () => {
  it('extracts the database name and derives the maintenance connection string', () => {
    const parsed = parseDatabaseConnectionString(
      'postgres://justus:justus@localhost:5433/justus_test',
    );
    expect(parsed.databaseName).toBe('justus_test');
    expect(parsed.maintenanceConnectionString).toBe(
      'postgres://justus:justus@localhost:5433/postgres',
    );
    expect(parsed.description).toBe('localhost:5433/justus_test');
  });

  it('accepts the postgresql:// scheme and percent-encoded database names', () => {
    const parsed = parseDatabaseConnectionString('postgresql://u:p@db.example.org/just%20us');
    expect(parsed.databaseName).toBe('just us');
    expect(parsed.description).toBe('db.example.org/just%20us');
  });

  it('decodes the database name like node-postgres, keeping escapes of reserved characters', () => {
    expect(parseDatabaseConnectionString('postgres://u:p@localhost/a%23b').databaseName).toBe(
      'a%23b',
    );
    expect(parseDatabaseConnectionString('postgres://u:p@localhost/a%3Fb').databaseName).toBe(
      'a%3Fb',
    );
    expect(parseDatabaseConnectionString('postgres://u:p@localhost/caf%C3%A9').databaseName).toBe(
      'café',
    );
  });

  it('rejects a malformed percent-escape in the database name', () => {
    expect(() => parseDatabaseConnectionString('postgres://u:p@localhost/bad%zzname')).toThrow(
      /malformed percent-escape/,
    );
    expect(() => parseDatabaseConnectionString('postgres://u:p@localhost/bad%zzname')).toThrow(
      DatabaseConfigurationError,
    );
  });

  it('rejects non-URL input', () => {
    expect(() => parseDatabaseConnectionString('not a url')).toThrow(DatabaseConfigurationError);
  });

  it('rejects other schemes', () => {
    expect(() => parseDatabaseConnectionString('mysql://u:p@localhost/db')).toThrow(
      /postgres:\/\/ or postgresql:\/\//,
    );
  });

  it('rejects a missing database name', () => {
    expect(() => parseDatabaseConnectionString('postgres://u:p@localhost:5433')).toThrow(
      /no database name/,
    );
    expect(() => parseDatabaseConnectionString('postgres://u:p@localhost:5433/')).toThrow(
      /no database name/,
    );
  });
});

describe('isSameDatabase', () => {
  it('treats loopback spellings, host case, and the default port as the same server', () => {
    const local = 'postgres://justus:justus@localhost:5433/justus';
    expect(isSameDatabase(local, 'postgres://other:pw@127.0.0.1:5433/justus')).toBe(true);
    expect(isSameDatabase(local, 'postgres://justus:justus@[::1]:5433/justus')).toBe(true);
    expect(isSameDatabase(local, 'postgres://justus:justus@LOCALHOST:5433/justus')).toBe(true);
    expect(
      isSameDatabase('postgres://u:p@db.example.org/app', 'postgres://u:p@db.example.org:5432/app'),
    ).toBe(true);
    expect(isSameDatabase('postgres:///app', 'postgres://u:p@localhost:5432/app')).toBe(true);
  });

  it('lets the host and port query parameters win, as node-postgres does', () => {
    expect(
      isSameDatabase(
        'postgres://u:p@ignored:5433/app?host=/var/run/postgresql',
        'postgres://u:p@%2Fvar%2Frun%2Fpostgresql:5433/app',
      ),
    ).toBe(true);
    expect(
      isSameDatabase(
        'postgres://u:p@elsewhere/app?host=localhost&port=5433',
        'postgres://u:p@127.0.0.1:5433/app',
      ),
    ).toBe(true);
  });

  it('tells different databases, ports, and servers apart', () => {
    const local = 'postgres://justus:justus@localhost:5433/justus';
    expect(isSameDatabase(local, 'postgres://justus:justus@localhost:5433/justus_test')).toBe(
      false,
    );
    expect(isSameDatabase(local, 'postgres://justus:justus@localhost:5432/justus')).toBe(false);
    expect(isSameDatabase(local, 'postgres://justus:justus@db.example.org:5433/justus')).toBe(
      false,
    );
    expect(
      isSameDatabase('postgres:///app?host=/var/run/postgresql', 'postgres:///app?host=/tmp'),
    ).toBe(false);
  });
});

describe('describeConnectionString', () => {
  it('never includes credentials', () => {
    const description = describeConnectionString('postgres://justus:s3cret@localhost:5433/justus');
    expect(description).toBe('localhost:5433/justus');
    expect(description).not.toContain('s3cret');
  });
});

describe('quotePostgresIdentifier', () => {
  it('double-quotes and escapes embedded quotes', () => {
    expect(quotePostgresIdentifier('justus_test')).toBe('"justus_test"');
    expect(quotePostgresIdentifier('odd"name')).toBe('"odd""name"');
  });

  it('rejects empty identifiers', () => {
    expect(() => quotePostgresIdentifier('')).toThrow(DatabaseConfigurationError);
  });

  it('rejects identifiers over 63 bytes', () => {
    expect(() => quotePostgresIdentifier('a'.repeat(64))).toThrow(/63 bytes/);
    expect(quotePostgresIdentifier('a'.repeat(63))).toBe(`"${'a'.repeat(63)}"`);
  });

  it('rejects NUL characters', () => {
    expect(() => quotePostgresIdentifier('bad\0name')).toThrow(/NUL/);
  });
});
