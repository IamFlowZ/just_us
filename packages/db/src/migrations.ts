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

/**
 * Applies every migration that has not been applied yet. Idempotent: a database that is already
 * current is left untouched. Serialized across processes with an advisory lock held on a
 * dedicated pool connection for the duration of the run; if releasing the lock fails as well,
 * the migration error is still reported (see `withSessionAdvisoryLock`).
 */
export async function applyMigrations(handle: Pick<DatabaseHandle, 'db' | 'pool'>): Promise<void> {
  const lockClient = await handle.pool.connect();
  await withSessionAdvisoryLock(lockClient, MIGRATION_ADVISORY_LOCK_KEY, () =>
    migrate(handle.db, { migrationsFolder: MIGRATIONS_FOLDER }),
  );
}
