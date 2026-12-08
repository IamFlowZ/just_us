/**
 * The guard in front of `just db-reset`, which drops and recreates two databases: it refuses a
 * database on another machine unless told otherwise, and never resets a production-named one.
 * Pure: decisions from parsed connection strings and argv, before any statement runs.
 */
import type { ParsedDatabaseConnectionString } from './database-admin.js';
import { DatabaseResetRefusedError, ScriptUsageError } from './errors.js';

/** The only argument db-reset accepts. */
export const RESET_REMOTE_FLAG = '--i-know-this-is-remote';
export const RESET_USAGE = `Usage: just db-reset [${RESET_REMOTE_FLAG}]`;
/**
 * A database whose name ends with this (in any case) is never reset, local or remote, flag or not.
 * The production stand-in `justus_production` lives on the local server, where the host guard
 * cannot protect it (M1-09 Q4).
 */
export const PROTECTED_DATABASE_NAME_SUFFIX = '_production';

/** Parsed `db-reset` arguments. */
export interface ResetArguments {
  /** True only when RESET_REMOTE_FLAG was passed. */
  readonly allowRemote: boolean;
}

/**
 * `[]` → `{ allowRemote: false }`; `[RESET_REMOTE_FLAG]` → `{ allowRemote: true }`. Anything else
 * (another word, the flag twice) throws `ScriptUsageError` with RESET_USAGE. Plain parsing, a
 * documented exception to "zod at every boundary": one literal flag, and zod is not a dependency
 * of @just-us/db (M1-09 Q5).
 */
export function parseResetArguments(argv: ReadonlyArray<string>): ResetArguments {
  const [first, ...rest] = argv;
  if (first === undefined) {
    return { allowRemote: false };
  }
  if (first === RESET_REMOTE_FLAG && rest.length === 0) {
    return { allowRemote: true };
  }
  const problem =
    first === RESET_REMOTE_FLAG
      ? `db-reset takes ${RESET_REMOTE_FLAG} at most once and nothing else`
      : `db-reset does not accept ${JSON.stringify(first)}`;
  throw new ScriptUsageError(problem, RESET_USAGE);
}

/**
 * Throws `DatabaseResetRefusedError`, before any statement:
 * - 'protected-name' when `database.databaseName` ends with PROTECTED_DATABASE_NAME_SUFFIX, in any
 *   case (no override);
 * - 'remote-host' when `!database.isLocalServer && !resetArguments.allowRemote`.
 * Messages name the variable and the credential-free description, for example:
 *   DB_RESET_REFUSED: Refusing to reset DATABASE_URL (db.example.com:5432/justus): it is not on this
 *   machine. db-reset only resets local databases (localhost, 127.0.0.1, ::1, or a Unix socket);
 *   pass --i-know-this-is-remote to reset a remote one.
 *   DB_RESET_REFUSED: Refusing to reset DATABASE_URL (localhost:5433/justus_production): databases
 *   named *_production are never reset. Drop it by hand if you really mean to.
 */
export function assertDatabaseResettable(
  database: ParsedDatabaseConnectionString,
  variable: 'DATABASE_URL' | 'TEST_DATABASE_URL',
  resetArguments: ResetArguments,
): void {
  if (database.databaseName.toLowerCase().endsWith(PROTECTED_DATABASE_NAME_SUFFIX)) {
    throw new DatabaseResetRefusedError('protected-name', variable, database.description);
  }
  if (!database.isLocalServer && !resetArguments.allowRemote) {
    throw new DatabaseResetRefusedError('remote-host', variable, database.description);
  }
}
