/**
 * M1-09 A12 (acceptance, tester): the `db-reset` guard, adversarially. Derived from the design's
 * §3.9 and §11 Q4, not from the implementation's tests. Decisions pinned here:
 *
 * - LOCAL means: TCP loopback spelled `localhost` (any case), `127.0.0.1`, `::1` / `[::1]`, or a Unix
 *   socket directory (a host starting with `/`). The host is the one node-postgres connects to, so a
 *   `?host=` query parameter wins over the URL's host in both directions.
 * - Everything else is refused fail-closed, including spellings that happen to reach loopback
 *   (`localhost.`, `127.0.0.2`, `127.1`, `0.0.0.0`, `[::ffff:127.0.0.1]`, `host.docker.internal`).
 * - A name ending `_production` (any case) is refused with or without the flag.
 * - A refusal never carries the password.
 */
import pg from 'pg';
import { describe, expect, it } from 'vitest';
import { parseDatabaseConnectionString } from './database-admin.js';
import { DatabaseResetRefusedError, ScriptUsageError } from './errors.js';
import { assertDatabaseResettable, parseResetArguments, RESET_REMOTE_FLAG } from './reset-guard.js';

const PASSWORD = 'Sup3r-Secret_pw';
const WITHOUT_FLAG = { allowRemote: false } as const;
const WITH_FLAG = { allowRemote: true } as const;

function resettable(
  connectionString: string,
  resetArguments: { readonly allowRemote: boolean } = WITHOUT_FLAG,
  variable: 'DATABASE_URL' | 'TEST_DATABASE_URL' = 'DATABASE_URL',
): void {
  assertDatabaseResettable(
    parseDatabaseConnectionString(connectionString),
    variable,
    resetArguments,
  );
}

function refusal(
  connectionString: string,
  resetArguments: { readonly allowRemote: boolean } = WITHOUT_FLAG,
  variable: 'DATABASE_URL' | 'TEST_DATABASE_URL' = 'DATABASE_URL',
): DatabaseResetRefusedError {
  try {
    resettable(connectionString, resetArguments, variable);
  } catch (error) {
    if (error instanceof DatabaseResetRefusedError) {
      return error;
    }
    throw error;
  }
  throw new Error(`expected a refusal for ${connectionString.replace(PASSWORD, '***')}`);
}

describe('hosts that count as local (allowed without the flag)', () => {
  it.each([
    'postgres://justus:pw@localhost:5433/justus',
    'postgres://justus:pw@LOCALHOST:5433/justus',
    'postgres://justus:pw@LocalHost/justus_test',
    'postgres://justus:pw@127.0.0.1:5433/justus',
    'postgres://justus:pw@[::1]:5433/justus',
    'postgres://justus:pw@[0:0:0:0:0:0:0:1]/justus',
    'postgresql://justus:pw@localhost:5433/justus_test',
    'postgres:///justus?host=/var/run/postgresql',
    'postgres://%2Fvar%2Frun%2Fpostgresql/justus',
    'postgres://justus:pw@db.example.com/justus?host=localhost',
  ])('%s', (connectionString) => {
    expect(() => resettable(connectionString)).not.toThrow();
  });

  it('justus and justus_test on localhost are resettable, for both variables', () => {
    expect(() => resettable('postgres://u:p@localhost:5433/justus', WITHOUT_FLAG)).not.toThrow();
    expect(() =>
      resettable('postgres://u:p@localhost:5433/justus_test', WITHOUT_FLAG, 'TEST_DATABASE_URL'),
    ).not.toThrow();
  });
});

describe('hosts that are refused without the flag (fail closed)', () => {
  it.each([
    ['a public name', 'postgres://u:p@db.example.com:5432/justus'],
    ['an IPv4 address', 'postgres://u:p@203.0.113.7/justus'],
    ['an IPv6 address in brackets', 'postgres://u:p@[2001:db8::1]:5432/justus'],
    ['127.0.0.2 (loopback range but not 127.0.0.1)', 'postgres://u:p@127.0.0.2/justus'],
    ['0.0.0.0', 'postgres://u:p@0.0.0.0/justus'],
    ['host.docker.internal', 'postgres://u:p@host.docker.internal/justus'],
    ['a trailing-dot localhost', 'postgres://u:p@localhost./justus'],
    ['a trailing-dot localhost spelled with %2e', 'postgres://u:p@localhost%2e/justus'],
    ['a short IPv4 literal (127.1)', 'postgres://u:p@127.1/justus'],
    ['a decimal IPv4 literal', 'postgres://u:p@2130706433/justus'],
    ['an IPv4-mapped IPv6 loopback', 'postgres://u:p@[::ffff:127.0.0.1]/justus'],
    ['a userinfo trick (localhost is the user)', 'postgres://localhost@evil.example.com/justus'],
    ['a lookalike subdomain', 'postgres://u:p@localhost.evil.example.com/justus'],
    ['a suffix lookalike', 'postgres://u:p@evillocalhost/justus'],
    [
      '?host= pointing away from a localhost URL host',
      'postgres://u:p@localhost/justus?host=db.example.com',
    ],
    ['a host list with a remote member (URL)', 'postgres://u:p@localhost,evil.example.com/justus'],
    [
      'a host list with a remote member (?host=)',
      'postgres://u:p@localhost/justus?host=localhost,evil.example.com',
    ],
    ['a remote host with an empty ?host=', 'postgres://u:p@evil.example.com/justus?host='],
  ])('%s', (_label, connectionString) => {
    const error = refusal(connectionString);
    expect(error.reason).toBe('remote-host');
    expect(error.code).toBe('DB_RESET_REFUSED');
    expect(error.message).toContain('DATABASE_URL');
    expect(error.message).toContain(RESET_REMOTE_FLAG);
  });

  it('the override lets a remote host through', () => {
    expect(() => resettable('postgres://u:p@db.example.com/justus', WITH_FLAG)).not.toThrow();
    expect(() => resettable('postgres://u:p@203.0.113.7/justus_test', WITH_FLAG)).not.toThrow();
  });

  it('names TEST_DATABASE_URL when that variable is the remote one', () => {
    const error = refusal(
      'postgres://u:p@db.example.com/justus_test',
      WITHOUT_FLAG,
      'TEST_DATABASE_URL',
    );
    expect(error.message).toContain('TEST_DATABASE_URL');
    expect(error.message).toContain('Refusing to reset TEST_DATABASE_URL');
  });
});

describe('safety property: isLocalServer implies node-postgres connects to this machine', () => {
  const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);
  const candidateHosts = [
    'localhost',
    'LOCALHOST',
    'localhost.',
    '127.0.0.1',
    '127.0.0.2',
    '127.1',
    '0.0.0.0',
    '[::1]',
    '[::ffff:127.0.0.1]',
    '[0:0:0:0:0:0:0:1]',
    'host.docker.internal',
    'db.example.com',
    'local%68ost',
    'localhost%2e',
    'localhost,evil.example.com',
    'evil.example.com%2Flocalhost',
    '%2Ftmp',
    '%2Fvar%2Frun%2Fpostgresql',
    '',
  ];
  const shapes: ReadonlyArray<(host: string) => string> = [
    (host) => `postgres://u:p@${host}/justus`,
    (host) => `postgres://u:p@${host}:5433/justus`,
    (host) => `postgres://u:p@localhost/justus?host=${host}`,
    (host) => `postgres://u:p@evil.example.com/justus?host=${host}`,
    (host) => `postgres://${host}/justus`,
  ];

  const urls = candidateHosts.flatMap((host) => shapes.map((shape) => shape(host)));

  it.each(urls)('%s', (connectionString) => {
    let parsed: ReturnType<typeof parseDatabaseConnectionString>;
    try {
      parsed = parseDatabaseConnectionString(connectionString);
    } catch {
      return; // refusing to parse is fail-closed
    }
    if (!parsed.isLocalServer) {
      return;
    }
    const driverHost = new pg.Client({ connectionString }).host ?? '';
    const isLoopbackOrSocket =
      LOOPBACK_HOSTS.has(driverHost.toLowerCase()) || driverHost.startsWith('/');
    expect(isLoopbackOrSocket, `pg connects to "${driverHost}"`).toBe(true);
  });
});

describe('_production names', () => {
  it.each([
    'postgres://u:p@localhost:5433/justus_production',
    'postgres://u:p@localhost:5433/JUSTUS_PRODUCTION',
    'postgres://u:p@localhost:5433/Justus_Production',
    'postgres://u:p@localhost:5433/anything_at_all_production',
    'postgres://u:p@localhost:5433/_production',
    'postgres://u:p@127.0.0.1/justus_production',
    'postgres:///justus_production?host=/var/run/postgresql',
    'postgres://u:p@db.example.com/justus_production',
  ])('%s is refused with and without the flag', (connectionString) => {
    const without = refusal(connectionString, WITHOUT_FLAG);
    const withFlag = refusal(connectionString, WITH_FLAG);
    expect(without.reason).toBe('protected-name');
    expect(withFlag.reason).toBe('protected-name');
    expect(withFlag.message).not.toMatch(/pass --i-know-this-is-remote/);
  });

  it('is refused for TEST_DATABASE_URL as well', () => {
    expect(
      refusal('postgres://u:p@localhost/justus_production', WITH_FLAG, 'TEST_DATABASE_URL').reason,
    ).toBe('protected-name');
  });

  it('percent-encoded spellings of the suffix are still caught (the name is decoded first)', () => {
    expect(refusal('postgres://u:p@localhost/justus%5Fproduction', WITH_FLAG).reason).toBe(
      'protected-name',
    );
  });

  it.each([
    'postgres://u:p@localhost/justus_production_backup',
    'postgres://u:p@localhost/production',
    'postgres://u:p@localhost/justus_prod',
    'postgres://u:p@localhost/justus_test',
  ])('does not refuse %s (suffix match only)', (connectionString) => {
    expect(() => resettable(connectionString)).not.toThrow();
  });

  it('checks the protected name before the host: a remote production database says protected-name', () => {
    expect(refusal('postgres://u:p@db.example.com/justus_production', WITHOUT_FLAG).reason).toBe(
      'protected-name',
    );
  });
});

describe('argv parsing', () => {
  it('accepts nothing and exactly the flag', () => {
    expect(parseResetArguments([])).toEqual({ allowRemote: false });
    expect(parseResetArguments([RESET_REMOTE_FLAG])).toEqual({ allowRemote: true });
  });

  it.each([
    ['--i-know-this-is-remot'],
    ['--i-know-this-is-remote-'],
    ['--i-know-this-is-remoted'],
    ['--I-KNOW-THIS-IS-REMOTE'],
    ['-i-know-this-is-remote'],
    ['i-know-this-is-remote'],
    ['--i-know-this-is-remote=true'],
    ['--i-know-this-is-remote=1'],
    ['--i-know-this-is-local'],
    ['--force'],
    ['--yes'],
    ['-y'],
    ['--'],
    ['remote'],
    [''],
    [' --i-know-this-is-remote'],
    ['--i-know-this-is-remote '],
    [RESET_REMOTE_FLAG, RESET_REMOTE_FLAG],
    [RESET_REMOTE_FLAG, '--force'],
    ['--force', RESET_REMOTE_FLAG],
    ['--dry-run'],
  ])('rejects %j with ScriptUsageError carrying the usage line', (...argv) => {
    let thrown: unknown;
    try {
      parseResetArguments(argv);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(ScriptUsageError);
    expect((thrown as ScriptUsageError).code).toBe('DB_SCRIPT_USAGE');
    expect((thrown as ScriptUsageError).message).toContain(
      `Usage: just db-reset [${RESET_REMOTE_FLAG}]`,
    );
  });
});

describe('redaction: no refusal or parse failure ever carries the password', () => {
  const passwords = [PASSWORD, 'p%40ss', 'pa%ss word', 'sp ace', 'ünï-çødé', 'a+b=c&d'];
  const urls = passwords.flatMap((password) => [
    `postgres://justus:${password}@db.example.com:5432/justus`,
    `postgres://justus:${password}@localhost:5433/justus_production`,
    `postgres://justus:${password}@db.example.com:5432/justus_production`,
    `postgres://justus:${password}@db.example.com:5432/justus?host=other.example.com`,
  ]);

  function collectText(error: DatabaseResetRefusedError): string {
    return [
      error.message,
      error.stack ?? '',
      String(error),
      error.databaseDescription,
      JSON.stringify(error.context),
      JSON.stringify({ ...error }),
      String(error.cause ?? ''),
    ].join('\n');
  }

  it.each(urls)('%s', (connectionString) => {
    const password = connectionString.slice(
      connectionString.indexOf(':', 'postgres://'.length) + 1,
      connectionString.indexOf('@'),
    );
    const text = collectText(refusal(connectionString));
    expect(text).not.toContain(password);
    expect(text).not.toContain(encodeURIComponent(password));
    expect(text).not.toContain('justus:');
  });

  it('a malformed or unusable connection string does not echo the password either', () => {
    for (const bad of [
      `postgres://justus:${PASSWORD}@/justus`,
      `postgres://justus:${PASSWORD}@localhost:5433/`,
      `postgres://justus:${PASSWORD}@localhost:5433/ju%zzstus`,
      `mysql://justus:${PASSWORD}@localhost:5433/justus`,
      `postgres://justus:${PASSWORD}@exa mple.com:99999/justus`,
    ]) {
      try {
        parseDatabaseConnectionString(bad);
      } catch (error) {
        const text = `${(error as Error).message}\n${(error as Error).stack}\n${JSON.stringify(error)}`;
        expect(text).not.toContain(PASSWORD);
      }
    }
  });
});
