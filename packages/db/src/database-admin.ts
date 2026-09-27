/**
 * Connection-string parsing and database-level administration (drop/create) used by
 * `src/reset.ts` and the fresh-database test helper.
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

/** `host:port` as node-postgres resolves it, with loopback spellings unified. */
function identifyServer(url: URL): string {
  const decodedHost = decodeHost(
    firstNonEmpty([url.searchParams.get('host'), url.hostname]) ?? DEFAULT_HOST,
    url,
  );
  // A leading slash is a Unix socket directory: a path, so its case matters.
  const normalizedHost = decodedHost.startsWith('/') ? decodedHost : decodedHost.toLowerCase();
  const server = LOOPBACK_HOSTS.has(normalizedHost) ? DEFAULT_HOST : normalizedHost;
  const port = firstNonEmpty([url.searchParams.get('port'), url.port]) ?? DEFAULT_PORT;
  return `${server}:${port}`;
}

/**
 * Decodes the database name the way node-postgres does (pg-connection-string applies `decodeURI`),
 * so these helpers administer the database the application actually connects to: `just%20us` is
 * "just us", while `a%23b` stays "a%23b" because `decodeURI` keeps escapes of reserved characters.
 * A malformed escape fails here instead of naming a different database than the driver would.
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

/**
 * Parses `postgres://user:password@host:port/database`. Fails fast with a
 * `DatabaseConfigurationError` on anything that is not a Postgres URL with a database name.
 */
export function parseDatabaseConnectionString(
  connectionString: string,
): ParsedDatabaseConnectionString {
  let url: URL;
  try {
    url = new URL(connectionString);
  } catch (cause) {
    throw new DatabaseConfigurationError(
      'Connection string is not a valid URL; expected postgres://user:password@host:port/database',
      { cause },
    );
  }
  if (!CONNECTION_STRING_SCHEMES.has(url.protocol)) {
    throw new DatabaseConfigurationError(
      `Connection string must use the postgres:// or postgresql:// scheme, got "${url.protocol}"`,
    );
  }
  const databaseName = decodeDatabaseName(url);
  if (databaseName.length === 0 || databaseName.includes('/')) {
    throw new DatabaseConfigurationError(
      `Connection string has no database name: ${describeConnectionUrl(url)}`,
    );
  }
  const maintenanceUrl = new URL(url);
  maintenanceUrl.pathname = `/${POSTGRES_MAINTENANCE_DATABASE}`;
  return {
    databaseName,
    maintenanceConnectionString: maintenanceUrl.toString(),
    description: describeConnectionUrl(url),
    identity: `${identifyServer(url)}/${databaseName}`,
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

/** Drops the database named by `connectionString` if it exists, terminating its sessions. */
export async function dropDatabase(connectionString: string): Promise<void> {
  await withMaintenancePool(connectionString, async (pool, databaseName) => {
    await pool.query(
      `drop database if exists ${quotePostgresIdentifier(databaseName)} with (force)`,
    );
  });
}
