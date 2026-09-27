/**
 * Proof that a code path only soft-deletes (design rule 6): while it runs, the named tables reject
 * every DELETE, so a stray hard delete fails the test instead of passing unnoticed.
 */
import type pg from 'pg';
import { quotePostgresIdentifier } from '../database-admin.js';

/**
 * Name of the trigger function, and of the trigger it backs on each table (trigger names are per
 * table). Distinctive, so dropping the function with CASCADE removes only this helper's triggers.
 */
export const FORBID_DELETES_TRIGGER_NAME = 'just_us_forbid_deletes';

/** What the trigger's error says, so a failing test explains itself. */
export const FORBIDDEN_DELETE_MESSAGE =
  'DELETE is forbidden here: rows are marked removed_at instead';

const QUOTED_FUNCTION_NAME = quotePostgresIdentifier(FORBID_DELETES_TRIGGER_NAME);

type Settled<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: unknown };

async function settle<T>(run: () => Promise<T>): Promise<Settled<T>> {
  try {
    return { ok: true, value: await run() };
  } catch (error) {
    return { ok: false, error };
  }
}

/**
 * Drops the function and, through CASCADE, every trigger that uses it, on any table. Also clears
 * what a crashed earlier run may have left behind.
 */
const DROP_FORBID_DELETES_SQL = `drop function if exists ${QUOTED_FUNCTION_NAME}() cascade`;

function buildInstallSql(tableNames: ReadonlyArray<string>): string {
  // plpgsql RAISE with the default SQLSTATE P0001 (raise_exception); the table name goes last.
  const createFunction = `create function ${QUOTED_FUNCTION_NAME}() returns trigger
    language plpgsql as $forbid$
    begin
      raise exception '${FORBIDDEN_DELETE_MESSAGE} (table %)', tg_table_name;
    end
    $forbid$`;
  const createTriggers = tableNames.map(
    (tableName) =>
      `create trigger ${QUOTED_FUNCTION_NAME} before delete on ${quotePostgresIdentifier(tableName)}
       for each statement execute function ${QUOTED_FUNCTION_NAME}()`,
  );
  return [DROP_FORBID_DELETES_SQL, createFunction, ...createTriggers].join(';\n');
}

/**
 * Runs `use` while every table in `tableNames` rejects DELETE, and returns its result. A
 * statement-level BEFORE DELETE trigger raises, so even a DELETE that matches no row fails, and so
 * does a delete cascading from a parent. TRUNCATE, the per-test cleanup, does not fire it. The
 * triggers and their function are dropped afterwards, also when `use` throws. `use`'s error always
 * surfaces; if the cleanup fails too, both are thrown together as an `AggregateError` (`use`'s
 * first), like `withSessionAdvisoryLock`.
 *
 * The triggers are ordinary DDL, visible to every connection. Integration test files hold the
 * test-database lock (`useTestDatabase`), so they never leak into another file's tests. Calls must
 * not nest: the inner call's cleanup would drop the outer call's triggers. Ingest cards reuse this
 * to prove their loaders only soft-delete.
 *
 * @example
 * await withDeletesForbidden(testDatabase.pool, ['sponsorships'], () =>
 *   replaceChildSet(testDatabase.db, { ... }),
 * );
 */
export async function withDeletesForbidden<T>(
  pool: pg.Pool,
  tableNames: ReadonlyArray<string>,
  use: () => Promise<T>,
): Promise<T> {
  if (tableNames.length === 0) {
    throw new Error(
      'withDeletesForbidden needs at least one table name: forbidding nothing proves nothing',
    );
  }
  // One simple-protocol query runs as one implicit transaction: all triggers or none.
  await pool.query(buildInstallSql(tableNames));
  const result = await settle(use);
  const removed = await settle(() => pool.query(DROP_FORBID_DELETES_SQL));
  if (!result.ok && !removed.ok) {
    throw new AggregateError(
      [result.error, removed.error],
      'The code run by withDeletesForbidden failed, and dropping its DELETE triggers failed too',
    );
  }
  if (!result.ok) {
    throw result.error;
  }
  if (!removed.ok) {
    throw removed.error;
  }
  return result.value;
}
