/**
 * Proof that a code path only soft-deletes (design rule 6): while it runs, the named tables reject
 * every DELETE, so a stray hard delete fails the test instead of passing unnoticed.
 */
import { randomBytes } from 'node:crypto';
import type pg from 'pg';
import { quotePostgresIdentifier } from '../database-admin.js';

/**
 * Prefix of every trigger function `withDeletesForbidden` creates. The rest is 12 random hex
 * characters per call, so nested and concurrent calls never share a function, and dropping one
 * call's function with CASCADE removes only that call's triggers. The trigger on each table carries
 * the function's name (trigger names are per table).
 */
export const FORBID_DELETES_FUNCTION_PREFIX = 'just_us_forbid_deletes_';

/** Matches a guard function name exactly: the prefix plus 12 lowercase hex characters. */
export const FORBID_DELETES_FUNCTION_NAME_PATTERN = /^just_us_forbid_deletes_[0-9a-f]{12}$/;

/** Random bytes in a guard function name: 12 hex characters. */
const FORBID_DELETES_RANDOM_BYTES = 6;

/** What the trigger's error says, so a failing test explains itself. */
export const FORBIDDEN_DELETE_MESSAGE =
  'DELETE is forbidden here: rows are marked removed_at instead';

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

/** A fresh guard function name for one call. */
function createGuardFunctionName(): string {
  return `${FORBID_DELETES_FUNCTION_PREFIX}${randomBytes(FORBID_DELETES_RANDOM_BYTES).toString('hex')}`;
}

/** Drops one guard function and, through CASCADE, every trigger that uses it, on any table. */
function buildDropSql(functionName: string): string {
  return `drop function if exists ${quotePostgresIdentifier(functionName)}() cascade`;
}

function buildInstallSql(functionName: string, tableNames: ReadonlyArray<string>): string {
  const quotedFunctionName = quotePostgresIdentifier(functionName);
  // plpgsql RAISE with the default SQLSTATE P0001 (raise_exception); the table name goes last.
  const createFunction = `create function ${quotedFunctionName}() returns trigger
    language plpgsql as $forbid$
    begin
      raise exception '${FORBIDDEN_DELETE_MESSAGE} (table %)', tg_table_name;
    end
    $forbid$`;
  const createTriggers = tableNames.map(
    (tableName) =>
      `create trigger ${quotedFunctionName} before delete on ${quotePostgresIdentifier(tableName)}
       for each statement execute function ${quotedFunctionName}()`,
  );
  return [createFunction, ...createTriggers].join(';\n');
}

/**
 * Runs `use` while every table in `tableNames` rejects DELETE, and returns its result. A
 * statement-level BEFORE DELETE trigger raises, so even a DELETE that matches no row fails, and so
 * does a delete cascading from a parent. TRUNCATE, the per-test cleanup, does not fire it.
 *
 * Each call installs its own function and triggers (one simple-protocol query, so all of them or
 * none) and drops only its own function afterwards, also when `use` throws. Calls may nest: the
 * inner call's cleanup leaves the outer guard in place. `use`'s error always surfaces; if the
 * cleanup fails too, both are thrown together as an `AggregateError` (`use`'s first), like
 * `withSessionAdvisoryLock`. A guard left behind by a killed process is not dropped by the next
 * call: `dropLeftoverDeleteGuards` removes it.
 *
 * The triggers are ordinary DDL, visible to every connection. Integration test files hold the
 * test-database lock (`useTestDatabase`), so they never leak into another file's tests. Ingest
 * cards reuse this to prove their loaders only soft-delete.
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
  const functionName = createGuardFunctionName();
  // One simple-protocol query runs as one implicit transaction: all triggers or none.
  await pool.query(buildInstallSql(functionName, tableNames));
  const result = await settle(use);
  const removed = await settle(() => pool.query(buildDropSql(functionName)));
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

/**
 * Drops every guard function in the current schema, and through CASCADE its triggers, that a
 * crashed or killed run left behind, and returns how many it dropped. Names come from pg_proc,
 * filtered by FORBID_DELETES_FUNCTION_NAME_PATTERN in TypeScript and quoted before they reach DDL.
 * Call it only while no `withDeletesForbidden` is active on the database: `useTestDatabase` calls
 * it in beforeAll, right after taking the test-database lock, when no other file can be using the
 * database. Any error propagates: a guard that cannot be dropped would break later tests.
 */
export async function dropLeftoverDeleteGuards(pool: pg.Pool): Promise<number> {
  const found = await pool.query<{ readonly name: string }>(
    `select p.proname as name
       from pg_proc p
       join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = current_schema() and starts_with(p.proname, $1)`,
    [FORBID_DELETES_FUNCTION_PREFIX],
  );
  const leftovers = found.rows
    .map(({ name }) => name)
    .filter((name) => FORBID_DELETES_FUNCTION_NAME_PATTERN.test(name));
  for (const name of leftovers) {
    await pool.query(buildDropSql(name));
  }
  return leftovers.length;
}
