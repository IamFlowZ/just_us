/**
 * The read-only database handle of the on-demand server: the request-time sibling of
 * getBuildDatabase. Same login role and the same read-only assertion; a pool that stays open for the
 * life of the server process.
 */
import { createDatabase, type DatabaseExecutor, describeConnectionString } from '@just-us/db';
import { WebDatabaseUnavailableError } from './errors.js';
import { assertReadOnlyRole } from './read-only-role.js';
import { loadWebEnvironment, type WebEnvironment } from './web-environment.js';

/** Lookups run at most 8 at once (LOOKUP_SETTINGS) and hold a connection only briefly. */
export const SERVER_DATABASE_MAX_CONNECTIONS = 4;

/**
 * Connects with WEB_DATABASE_URL, proves the connection, and asserts the role is read-only. Throws
 * WebDatabaseUnavailableError (names host:port/db, never credentials) or
 * WebDatabaseRoleNotReadOnlyError.
 */
export async function createServerDatabase(environment: WebEnvironment): Promise<DatabaseExecutor> {
  const connectionString = environment.WEB_DATABASE_URL.reveal();
  const handle = createDatabase({
    connectionString,
    maxConnections: SERVER_DATABASE_MAX_CONNECTIONS,
  });
  try {
    await handle.pool.query('select 1');
  } catch (cause) {
    await handle.close().catch(() => undefined);
    throw new WebDatabaseUnavailableError(describeConnectionString(connectionString), cause);
  }
  try {
    await assertReadOnlyRole(handle.db);
  } catch (error) {
    await handle.close();
    throw error;
  }
  return handle.db;
}

let serverDatabase: Promise<DatabaseExecutor> | undefined;

/**
 * The read-only handle of this server process, created on first use. Unlike the build's, a failed
 * creation is forgotten, so the next request tries again: a database that was briefly down must not
 * break the lookup until a restart. Each failure reaches the request that saw it (logged as `failed`).
 */
export function getServerDatabase(): Promise<DatabaseExecutor> {
  if (serverDatabase === undefined) {
    const created = createServerDatabase(loadWebEnvironment());
    serverDatabase = created;
    created.catch(() => {
      if (serverDatabase === created) {
        serverDatabase = undefined;
      }
    });
  }
  return serverDatabase;
}
