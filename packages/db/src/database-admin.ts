/**
 * Connection-string parsing and database-level administration (drop/create) used by
 * `src/reset.ts`, `src/clean-test-databases.ts` and the fresh-database test helper.
 */
import pg from 'pg';
import { DatabaseConfigurationError } from './errors.js';

/** The database every Postgres server has, used to run CREATE/DROP DATABASE. */
export const POSTGRES_MAINTENANCE_DATABASE = 'postgres';
const POSTGRES_IDENTIFIER_MAX_BYTES = 63;
const CONNECTION_STRING_SCHEMES: ReadonlySet<string> = new Set(['postgres:', 'postgresql:']);
/** Host spellings that all reach this machine over TCP loopback. */
const LOOPBACK_HOSTS: ReadonlySet<string> = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);
/** What node-postgres connects to when a connection string names no host or port. */
const DEFAULT_HOST = 'localhost';
const DEFAULT_PORT = '5432';
/** What makes pg-connection-string re-encode a whole connection string before parsing it. */
const NODE_POSTGRES_REENCODE_TRIGGER = / |%[^a-f0-9]|%[a-f0-9][^a-f0-9]/i;
/** After `encodeURI`, pg-connection-string restores `%25dd` to `%dd` for two decimal digits only. */
const NODE_POSTGRES_RESTORED_ESCAPE = /%25(\d\d)/g;

/** The parts of a Postgres connection string the admin helpers need. */
export interface ParsedDatabaseConnectionString {
  /** The database the connection string points at. */
  readonly databaseName: string;
  /** Same server and credentials, pointed at the `postgres` maintenance database. */
  readonly maintenanceConnectionString: string;
  /** `host:port/database`, safe for logs and error messages (no credentials). */
  readonly description: string;
  /**
   * The server and database the driver reaches, normalized for comparison: `host` and `port`
   * query parameters win over the URL's (as in node-postgres), loopback spellings collapse to
   * `localhost`, and a missing port is 5432. Equal identities mean the same database.
   */
  readonly identity: string;
  /**
   * The server host as node-postgres resolves it (a `host` query parameter wins over the URL's):
   * loopback spellings are 'localhost'; a socket directory stays a path.
   */
  readonly host: string;
  /**
   * True for 'localhost' (any loopback spelling: localhost, 127.0.0.1, ::1, [::1]) and Unix-socket
   * directories; false for every other host, including other 127.x addresses.
   */
  readonly isLocalServer: boolean;
}

/**
 * The string pg-connection-string actually parses: unchanged unless it contains a space or a
 * malformed percent-escape anywhere, in which case the whole string is re-encoded exactly as the
 * driver does (`encodeURI`, then `%25dd` back to `%dd` for two decimal digits). A valid escape with a
 * hex letter elsewhere, such as `%2D`, is then double-encoded and decoded only once, so it survives
 * literally: `postgres://u:pa%ss@host/just%2Dus` connects to the database "just%2Dus". Every part
 * the admin helpers derive (database name, host, port, maintenance string) is taken from this
 * string, so they administer the database the driver connects to.
 */
export function reencodeLikeNodePostgres(connectionString: string): string {
  if (!NODE_POSTGRES_REENCODE_TRIGGER.test(connectionString)) {
    return connectionString;
  }
  try {
    return encodeURI(connectionString).replace(NODE_POSTGRES_RESTORED_ESCAPE, '%$1');
  } catch (cause) {
    // encodeURI rejects lone surrogates; never echo the string, which may carry credentials.
    throw new DatabaseConfigurationError(
      'Connection string contains a character that cannot be percent-encoded',
      { cause },
    );
  }
}

function describeConnectionUrl(url: URL): string {
  const port = url.port === '' ? '' : `:${url.port}`;
  return `${url.hostname}${port}${url.pathname}`;
}

function firstNonEmpty(values: ReadonlyArray<string | null>): string | undefined {
  return values.find((value): value is string => value !== null && value.length > 0);
}

/** Decodes a host like node-postgres (`%2Ftmp` is the socket directory `/tmp`). */
function decodeHost(host: string, url: URL): string {
  try {
    return decodeURIComponent(host);
  } catch (cause) {
    throw new DatabaseConfigurationError(
      `Connection string has a malformed percent-escape in its host: ${describeConnectionUrl(url)}`,
      { cause },
    );
  }
}

/** The environment node-postgres falls back to for a host or port the URL leaves out. */
export type ConnectionEnvironment = Readonly<Record<string, string | undefined>>;

/**
 * The host node-postgres connects to, with loopback spellings unified to 'localhost'. A URL that
 * names no host (`postgres:///justus`) does not mean this machine: pg then uses `PGHOST`, and only
 * when that is unset or empty its default, localhost. So a host-less URL is local only when
 * `PGHOST` resolves locally (fail closed: `PGHOST=db.example.com` makes it remote).
 */
function resolveServerHost(url: URL, environment: ConnectionEnvironment): string {
  const decodedHost = decodeHost(
    firstNonEmpty([url.searchParams.get('host'), url.hostname, environment['PGHOST'] ?? null]) ??
      DEFAULT_HOST,
    url,
  );
  // A leading slash is a Unix socket directory: a path, so its case matters.
  const normalizedHost = decodedHost.startsWith('/') ? decodedHost : decodedHost.toLowerCase();
  return LOOPBACK_HOSTS.has(normalizedHost) ? DEFAULT_HOST : normalizedHost;
}

/** The port node-postgres connects to: the `port` query parameter, the URL's, `PGPORT`, or 5432. */
function resolveServerPort(url: URL, environment: ConnectionEnvironment): string {
  return (
    firstNonEmpty([url.searchParams.get('port'), url.port, environment['PGPORT'] ?? null]) ??
    DEFAULT_PORT
  );
}

/** A host on this machine: TCP loopback (already unified to 'localhost') or a socket directory. */
function isLocalHost(host: string): boolean {
  return host === DEFAULT_HOST || host.startsWith('/');
}

/**
 * Decodes the database name the way node-postgres does (pg-connection-string applies `decodeURI`
 * to the re-encoded string), so these helpers administer the database the application actually
 * connects to: `just%20us` is "just us", while `a%23b` stays "a%23b" because `decodeURI` keeps
 * escapes of reserved characters. A malformed escape fails here instead of naming a different
 * database than the driver would.
 */
function decodeDatabaseName(url: URL): string {
  const encodedName = url.pathname.replace(/^\//, '');
  try {
    return decodeURI(encodedName);
  } catch (cause) {
    throw new DatabaseConfigurationError(
      `Connection string has a malformed percent-escape in its database name: ${describeConnectionUrl(url)}`,
      { cause },
    );
  }
}

function parseConnectionUrl(connectionString: string): URL {
  try {
    return new URL(connectionString);
  } catch (cause) {
    throw new DatabaseConfigurationError(
      'Connection string is not a valid URL; expected postgres://user:password@host:port/database',
      { cause },
    );
  }
}

/**
 * Parses `postgres://user:password@host:port/database` the way node-postgres does (see
 * `reencodeLikeNodePostgres`). Fails fast with a `DatabaseConfigurationError` on anything that is
 * not a Postgres URL with a database name, and on a malformed percent-escape in the database name
 * itself: the driver would connect to a database literally named with the `%`, which is never what
 * was meant. The maintenance string is built from the re-encoded URL; it holds no space and no
 * malformed escape, so the driver decodes the same user and password from it. A URL without a host
 * or port takes them from `environment` (`PGHOST`, `PGPORT`; default `process.env`), as the driver
 * does; tests inject it instead of writing to `process.env`.
 */
export function parseDatabaseConnectionString(
  connectionString: string,
  environment: ConnectionEnvironment = process.env,
): ParsedDatabaseConnectionString {
  const originalUrl = parseConnectionUrl(connectionString);
  if (!CONNECTION_STRING_SCHEMES.has(originalUrl.protocol)) {
    throw new DatabaseConfigurationError(
      `Connection string must use the postgres:// or postgresql:// scheme, got "${originalUrl.protocol}"`,
    );
  }
  // On the original path: a malformed escape in the name fails here (see above).
  decodeDatabaseName(originalUrl);
  const url = parseConnectionUrl(reencodeLikeNodePostgres(connectionString));
  const databaseName = decodeDatabaseName(url);
  if (databaseName.length === 0 || databaseName.includes('/')) {
    throw new DatabaseConfigurationError(
      `Connection string has no database name: ${describeConnectionUrl(url)}`,
    );
  }
  const host = resolveServerHost(url, environment);
  const maintenanceUrl = new URL(url);
  maintenanceUrl.pathname = `/${POSTGRES_MAINTENANCE_DATABASE}`;
  return {
    databaseName,
    maintenanceConnectionString: maintenanceUrl.toString(),
    description: describeConnectionUrl(url),
    identity: `${host}:${resolveServerPort(url, environment)}/${databaseName}`,
    host,
    isLocalServer: isLocalHost(host),
  };
}

/** True when both connection strings reach the same database on the same server. */
export function isSameDatabase(
  firstConnectionString: string,
  secondConnectionString: string,
): boolean {
  return (
    parseDatabaseConnectionString(firstConnectionString).identity ===
    parseDatabaseConnectionString(secondConnectionString).identity
  );
}

/** `host:port/database` for a connection string, without credentials. */
export function describeConnectionString(connectionString: string): string {
  return parseDatabaseConnectionString(connectionString).description;
}

/**
 * Double-quotes an identifier for use in DDL (`pg` binds parameters only in DML). Rejects
 * identifiers Postgres itself would reject so a typo fails here, not deep inside a statement.
 */
export function quotePostgresIdentifier(identifier: string): string {
  if (identifier.length === 0) {
    throw new DatabaseConfigurationError('Postgres identifiers cannot be empty');
  }
  if (identifier.includes('\0')) {
    throw new DatabaseConfigurationError('Postgres identifiers cannot contain NUL characters');
  }
  if (Buffer.byteLength(identifier, 'utf8') > POSTGRES_IDENTIFIER_MAX_BYTES) {
    throw new DatabaseConfigurationError(
      `Postgres identifiers are limited to ${POSTGRES_IDENTIFIER_MAX_BYTES} bytes: "${identifier}"`,
    );
  }
  return `"${identifier.replaceAll('"', '""')}"`;
}

async function withMaintenancePool<T>(
  connectionString: string,
  use: (pool: pg.Pool, databaseName: string) => Promise<T>,
): Promise<T> {
  const parsed = parseDatabaseConnectionString(connectionString);
  const pool = new pg.Pool({ connectionString: parsed.maintenanceConnectionString, max: 1 });
  try {
    return await use(pool, parsed.databaseName);
  } finally {
    await pool.end();
  }
}

/**
 * Drops the database named by `connectionString` if it exists (terminating its sessions) and
 * creates it again, empty. Connects through the `postgres` maintenance database on the same
 * server. Migrations are a separate step (`applyMigrations`).
 */
export async function recreateDatabase(connectionString: string): Promise<void> {
  await withMaintenancePool(connectionString, async (pool, databaseName) => {
    const quoted = quotePostgresIdentifier(databaseName);
    await pool.query(`drop database if exists ${quoted} with (force)`);
    await pool.query(`create database ${quoted}`);
  });
}

/** SQLSTATE object_in_use: DROP DATABASE without FORCE found a session connected to it. */
const OBJECT_IN_USE_SQLSTATE = '55006';

/** One database on the server and how many sessions are connected to it. */
export interface DatabaseSessionCount {
  readonly name: string;
  readonly sessions: number;
}

function isDatabaseSessionCount(row: unknown): row is DatabaseSessionCount {
  return (
    typeof row === 'object' &&
    row !== null &&
    'name' in row &&
    typeof row.name === 'string' &&
    'sessions' in row &&
    Number.isSafeInteger(row.sessions)
  );
}

/**
 * Every non-template database on the server of `connectionString` and how many sessions are
 * connected to it (pg_database left join pg_stat_activity), sorted by name. Runs through the
 * maintenance database, so its own session counts toward `postgres` only.
 */
export async function listDatabaseSessionCounts(
  connectionString: string,
): Promise<ReadonlyArray<DatabaseSessionCount>> {
  return withMaintenancePool(connectionString, async (pool) => {
    const result = await pool.query(
      `select d.datname as name, count(a.pid)::int as sessions
         from pg_database d
         left join pg_stat_activity a on a.datname = d.datname
        where not d.datistemplate
        group by d.datname
        order by d.datname`,
    );
    const rows: ReadonlyArray<unknown> = result.rows;
    return rows.map((row) => {
      if (!isDatabaseSessionCount(row)) {
        throw new Error(`pg_database returned an unexpected row: ${JSON.stringify(row)}`);
      }
      return { name: row.name, sessions: row.sessions };
    });
  });
}

/** What `dropDatabaseIfIdle` did. */
export const IDLE_DROP_OUTCOMES = ['dropped', 'in-use'] as const;
/** One of `IDLE_DROP_OUTCOMES`. */
export type IdleDropOutcome = (typeof IDLE_DROP_OUTCOMES)[number];

function isObjectInUse(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    error.code === OBJECT_IN_USE_SQLSTATE
  );
}

/**
 * `drop database if exists <databaseName>` on the server of `connectionString`, without FORCE: a
 * database that gained a session is refused by Postgres (SQLSTATE 55006), which is reported as
 * 'in-use', not thrown. Any other error propagates. Unlike `dropDatabase`, it never terminates a
 * session.
 */
export async function dropDatabaseIfIdle(
  connectionString: string,
  databaseName: string,
): Promise<IdleDropOutcome> {
  return withMaintenancePool(connectionString, async (pool) => {
    try {
      await pool.query(`drop database if exists ${quotePostgresIdentifier(databaseName)}`);
      return 'dropped';
    } catch (error) {
      if (isObjectInUse(error)) {
        return 'in-use';
      }
      throw error;
    }
  });
}

/** Drops the database named by `connectionString` if it exists, terminating its sessions. */
export async function dropDatabase(connectionString: string): Promise<void> {
  await withMaintenancePool(connectionString, async (pool, databaseName) => {
    await pool.query(
      `drop database if exists ${quotePostgresIdentifier(databaseName)} with (force)`,
    );
  });
}
