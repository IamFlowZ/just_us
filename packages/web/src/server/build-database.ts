/**
 * The one read-only database handle of a build (or dev server) process. Every page's frontmatter
 * awaits getBuildDatabase(). The memoised promise is the package's one piece of module state: Astro
 * bundles this module into the prerender chunk, so a close hook in an integration would hold a
 * different instance; instead the pool lets the process exit once it is idle.
 */
import { createDatabase, type DatabaseExecutor, describeConnectionString } from '@just-us/db';
import { WebDatabaseUnavailableError } from './errors.js';
import { assertReadOnlyRole } from './read-only-role.js';
import { loadWebEnvironment, type WebEnvironment } from './web-environment.js';

/** Bounds build-time connection pressure when Astro prerenders pages concurrently. */
export const BUILD_DATABASE_MAX_CONNECTIONS = 4;
/** Idle clients close quickly so the build process can exit (allowExitOnIdle). */
export const BUILD_DATABASE_IDLE_TIMEOUT_MILLIS = 1_000;

/**
 * Connects with the environment's WEB_DATABASE_URL, proves the connection, and asserts the role is
 * read-only. Throws WebDatabaseUnavailableError (names host:port/db, never credentials) or
 * WebDatabaseRoleNotReadOnlyError.
 */
export async function createBuildDatabase(environment: WebEnvironment): Promise<DatabaseExecutor> {
  const connectionString = environment.WEB_DATABASE_URL.reveal();
  const handle = createDatabase({
    connectionString,
    maxConnections: BUILD_DATABASE_MAX_CONNECTIONS,
    allowExitOnIdle: true,
    idleTimeoutMillis: BUILD_DATABASE_IDLE_TIMEOUT_MILLIS,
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

let buildDatabase: Promise<DatabaseExecutor> | undefined;

/**
 * The read-only handle of this process, created on first use. A failed creation rejects every
 * caller and is not retried: a failed build should be loud.
 */
export function getBuildDatabase(): Promise<DatabaseExecutor> {
  buildDatabase ??= createBuildDatabase(loadWebEnvironment());
  return buildDatabase;
}
