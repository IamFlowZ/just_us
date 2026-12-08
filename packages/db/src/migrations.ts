/**
 * Applies the committed drizzle-kit migrations under packages/db/drizzle.
 */
import { fileURLToPath } from 'node:url';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { withSessionAdvisoryLock } from './advisory-lock.js';
import type { DatabaseHandle } from './client.js';

/** Absolute path of the committed migrations folder (`packages/db/drizzle`). */
export const MIGRATIONS_FOLDER = fileURLToPath(new URL('../drizzle', import.meta.url));

/**
 * Session-level advisory lock taken while migrating. Drizzle's migrator takes no lock of its
 * own, so two processes migrating the same database at once (parallel test workers, a deploy
 * racing a script) would both try to apply the same migration. The key is arbitrary but fixed.
 */
export const MIGRATION_ADVISORY_LOCK_KEY = 726_020_001;

/** How long applyMigrations waits for another session's migration run before failing. */
export const DEFAULT_MIGRATION_LOCK_TIMEOUT_MILLIS = 60_000;

/** Options of `applyMigrations`. */
export interface ApplyMigrationsOptions {
  /**
   * How long to wait for MIGRATION_ADVISORY_LOCK_KEY. Defaults to
   * DEFAULT_MIGRATION_LOCK_TIMEOUT_MILLIS; test helpers pass TEST_MIGRATION_LOCK_TIMEOUT_MILLIS.
   */
  readonly lockTimeoutMillis?: number;
  /** Abandons the wait for the migration lock (see `acquireSessionAdvisoryLock`). */
  readonly signal?: AbortSignal;
}

/**
 * Who holds the migration lock: a single bigint advisory key keeps its high half in `classid`, its
 * low half in `objid`, and `objsubid = 1`.
 */
const MIGRATION_LOCK_HOLDER_QUERY = `select pid, application_name, state from pg_stat_activity where pid in (select pid from pg_locks where locktype = 'advisory' and classid = 0 and objid = ${MIGRATION_ADVISORY_LOCK_KEY} and objsubid = 1 and granted)`;

/**
 * Applies every migration that has not been applied yet. Idempotent: a database that is already
 * current is left untouched. Serialized across processes with an advisory lock held on a
 * dedicated pool connection for the duration of the run; if releasing the lock fails as well,
 * the migration error is still reported (see `withSessionAdvisoryLock`). Waits at most
 * `lockTimeoutMillis` for another session's run and then fails with `AdvisoryLockTimeoutError`,
 * whose message names the query that finds the holder.
 */
export async function applyMigrations(
  handle: Pick<DatabaseHandle, 'db' | 'pool'>,
  options: ApplyMigrationsOptions = {},
): Promise<void> {
  const lockClient = await handle.pool.connect();
  await withSessionAdvisoryLock(
    lockClient,
    MIGRATION_ADVISORY_LOCK_KEY,
    {
      timeoutMillis: options.lockTimeoutMillis ?? DEFAULT_MIGRATION_LOCK_TIMEOUT_MILLIS,
      lockName: 'the migration lock',
      remedy: `another session is applying migrations to this database. Find it with: ${MIGRATION_LOCK_HOLDER_QUERY}`,
      control: handle.pool,
      ...(options.signal === undefined ? {} : { signal: options.signal }),
    },
    () => migrate(handle.db, { migrationsFolder: MIGRATIONS_FOLDER }),
  );
}
