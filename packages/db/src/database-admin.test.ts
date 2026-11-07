import pg from 'pg';
import { describe, expect, it } from 'vitest';
import {
  describeConnectionString,
  isSameDatabase,
  parseDatabaseConnectionString,
  quotePostgresIdentifier,
  reencodeLikeNodePostgres,
} from './database-admin.js';
import { DatabaseConfigurationError } from './errors.js';

/** What node-postgres itself resolves from a connection string (no connection is made). */
function resolvedByNodePostgres(connectionString: string): {
  readonly database: string | undefined;
  readonly user: string | undefined;
  readonly password: unknown;
} {
  const client = new pg.Client({ connectionString });
  return { database: client.database, user: client.user, password: client.password };
}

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

describe('database-name parity with node-postgres (M1-09 A5)', () => {
  // `pg` re-encodes the whole string when a space or a malformed escape appears anywhere, so an
  // escape like %2D elsewhere survives literally. new pg.Client(...) is the oracle: a pg upgrade that
  // changes the rule fails this table.
  it.each([
    ['plain escape', 'postgres://u:p@localhost:5433/just%2Dus', 'just-us'],
    ['malformed % in the password', 'postgres://u:pa%ss@localhost:5433/just%2Dus', 'just%2Dus'],
    ['space in the password', 'postgres://u:p w@localhost:5433/just%2Dus', 'just%2Dus'],
    ['decimal escape restored after re-encoding', 'postgres://u:pa%zz@localhost:5433/a%20b', 'a b'],
    ['malformed % in the user name', 'postgres://u%:p@localhost:5433/db%2Dx', 'db%2Dx'],
    [
      'multi-byte escape with a re-encode',
      'postgres://u:pa%ss@localhost:5433/caf%C3%A9',
      'caf%C3%A9',
    ],
    ['double-encoded name with a re-encode', 'postgres://u:pa%ss@localhost:5433/a%2520b', 'a%20b'],
    ['space in the database name', 'postgres://u:p@localhost/just us', 'just us'],
    ['reserved character kept escaped', 'postgres://u:p@localhost/a%23b', 'a%23b'],
    ['multi-byte escape', 'postgres://u:p@localhost/caf%C3%A9', 'café'],
  ])('%s: %s names %j, as pg resolves it', (_label, connectionString, expected) => {
    expect(resolvedByNodePostgres(connectionString).database).toBe(expected);
    expect(parseDatabaseConnectionString(connectionString).databaseName).toBe(expected);
  });

  it.each([
    'postgres://u:p@localhost:5433/just%2Dus',
    'postgres://u:pa%ss@localhost:5433/just%2Dus',
    'postgres://u:p w@localhost:5433/just%2Dus',
    'postgres://u:p%20%zz@localhost:5433/db%41x',
    'postgres://u%:p@localhost:5433/db%2Dx',
  ])(
    'the maintenance string of %s gives pg the same user and password, on the postgres database',
    (connectionString) => {
      const { maintenanceConnectionString } = parseDatabaseConnectionString(connectionString);
      const original = resolvedByNodePostgres(connectionString);
      const maintenance = resolvedByNodePostgres(maintenanceConnectionString);

      expect(maintenance.user).toBe(original.user);
      expect(maintenance.password).toBe(original.password);
      expect(maintenance.database).toBe('postgres');
      // pg would not re-encode it a second time.
      expect(reencodeLikeNodePostgres(maintenanceConnectionString)).toBe(
        maintenanceConnectionString,
      );
    },
  );

  it('still rejects a malformed escape in the database name itself, even when pg would accept it', () => {
    // pg would connect to a database literally named "bad%zzname"; that is never what was meant.
    expect(resolvedByNodePostgres('postgres://u:p@localhost/bad%zzname').database).toBe(
      'bad%zzname',
    );
    expect(() => parseDatabaseConnectionString('postgres://u:p@localhost/bad%zzname')).toThrow(
      DatabaseConfigurationError,
    );
  });

  it('leaves a string without a space or malformed escape untouched', () => {
    const connectionString = 'postgres://u:p%40ss@localhost:5433/just%2Dus?host=localhost';
    expect(reencodeLikeNodePostgres(connectionString)).toBe(connectionString);
  });

  it('describes and identifies the database pg connects to, never with credentials', () => {
    const parsed = parseDatabaseConnectionString('postgres://u:s3cr%t@localhost:5433/just%2Dus');
    expect(parsed.databaseName).toBe('just%2Dus');
    expect(parsed.identity).toBe('localhost:5433/just%2Dus');
    expect(parsed.description).not.toContain('s3cr');
  });
});

describe('host and isLocalServer (M1-09 A12)', () => {
  it.each([
    ['postgres://u:p@localhost:5433/justus', 'localhost'],
    ['postgres://u:p@LOCALHOST:5433/justus', 'localhost'],
    ['postgres://u:p@127.0.0.1:5433/justus', 'localhost'],
    ['postgres://u:p@[::1]:5433/justus', 'localhost'],
    ['postgres:///justus', 'localhost'],
    ['postgres://u:p@%2Fvar%2Frun%2Fpostgresql/justus', '/var/run/postgresql'],
    ['postgres://u:p@ignored/justus?host=/tmp', '/tmp'],
    ['postgres://u:p@db.example.invalid:5432/justus?host=localhost', 'localhost'],
  ])('%s is local (host %j)', (connectionString, host) => {
    const parsed = parseDatabaseConnectionString(connectionString);
    expect(parsed.host).toBe(host);
    expect(parsed.isLocalServer).toBe(true);
  });

  it.each([
    ['postgres://u:p@db.example.com:5432/justus', 'db.example.com'],
    ['postgres://u:p@10.0.0.5:5432/justus', '10.0.0.5'],
    ['postgres://u:p@127.0.0.2:5432/justus', '127.0.0.2'],
    ['postgres://u:p@localhost.example.com/justus', 'localhost.example.com'],
    // The host query parameter wins over the URL's host, as in node-postgres.
    ['postgres://u:p@localhost:5433/justus?host=db.example.com', 'db.example.com'],
  ])('%s is not local (host %j)', (connectionString, host) => {
    const parsed = parseDatabaseConnectionString(connectionString);
    expect(parsed.host).toBe(host);
    expect(parsed.isLocalServer).toBe(false);
  });
});

describe('a URL without a host follows PGHOST, as node-postgres does (fail closed)', () => {
  const HOSTLESS = 'postgres:///justus';

  it.each([
    ['PGHOST unset', {}, 'localhost'],
    ['PGHOST empty', { PGHOST: '' }, 'localhost'],
    ['PGHOST a loopback address', { PGHOST: '127.0.0.1' }, 'localhost'],
    ['PGHOST a socket directory', { PGHOST: '/var/run/postgresql' }, '/var/run/postgresql'],
  ])('%s: local (%j)', (_label, environment, host) => {
    const parsed = parseDatabaseConnectionString(HOSTLESS, environment);
    expect(parsed.host).toBe(host);
    expect(parsed.isLocalServer).toBe(true);
  });

  it('PGHOST naming another machine makes a host-less URL remote', () => {
    const parsed = parseDatabaseConnectionString(HOSTLESS, {
      PGHOST: 'db.example.com',
      PGPORT: '6543',
    });
    expect(parsed.host).toBe('db.example.com');
    expect(parsed.isLocalServer).toBe(false);
    expect(parsed.identity).toBe('db.example.com:6543/justus');
  });

  it('a host in the URL (or its host parameter) wins over PGHOST', () => {
    const remote = { PGHOST: 'db.example.com' };
    expect(
      parseDatabaseConnectionString('postgres://u:p@localhost:5433/justus', remote).isLocalServer,
    ).toBe(true);
    expect(
      parseDatabaseConnectionString('postgres:///justus?host=/tmp', remote).isLocalServer,
    ).toBe(true);
  });
});
