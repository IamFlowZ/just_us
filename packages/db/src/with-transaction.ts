/**
 * The one way this project opens a transaction (M2-18 U4). Drizzle's `transaction()` issues a
 * ROLLBACK when the body throws; when the connection is already gone that ROLLBACK fails too, and
 * Drizzle throws the rollback's error ("Failed query: rollback"), losing the body's real failure.
 * `withTransaction` keeps the body's error: unchanged when the rollback succeeds, or as the `cause`
 * of a TransactionRollbackFailedError when it does not. A convention test
 * (`transaction-call-sites.test.ts`) forbids calling `.transaction(` anywhere else.
 */
import { type ExtractTablesWithRelations, is } from 'drizzle-orm';
import type { NodePgQueryResultHKT } from 'drizzle-orm/node-postgres';
import { PgTransaction, type PgTransactionConfig } from 'drizzle-orm/pg-core';
import type { DatabaseExecutor, DatabaseSchema } from './client.js';
import { InvalidLoaderArgumentError, TransactionRollbackFailedError } from './errors.js';

/** The handle a transaction body receives (a `DatabaseExecutor`, so loaders accept it unchanged). */
export type DatabaseTransaction = PgTransaction<
  NodePgQueryResultHKT,
  DatabaseSchema,
  ExtractTablesWithRelations<DatabaseSchema>
>;

/** What `classifyTransactionFailure` reads. */
export interface TransactionFailureInput {
  /** What Drizzle's `transaction()` rejected with. */
  readonly caught: unknown;
  /** Present only when the body itself threw. */
  readonly bodyFailure: { readonly error: unknown } | undefined;
}

/**
 * Pure: what to throw after Drizzle's transaction rejected.
 * - The body did not throw: BEGIN or COMMIT failed; `caught` passes through (limitation L1: when the
 *   rollback after a failed commit also fails, Drizzle reports the rollback error, whose cause chain
 *   still holds the connection error).
 * - Drizzle re-threw the body's own error: the rollback worked; pass it through (identity kept).
 * - The body's error is already a TransactionRollbackFailedError: an inner savepoint reported the dead
 *   connection and this level's rollback failed on the same connection; pass it through (one wrap).
 * - Otherwise the rollback failed: wrap, with the body's error as `cause`.
 */
export function classifyTransactionFailure(input: TransactionFailureInput): unknown {
  const { caught, bodyFailure } = input;
  if (bodyFailure === undefined || caught === bodyFailure.error) {
    return caught;
  }
  if (bodyFailure.error instanceof TransactionRollbackFailedError) {
    return bodyFailure.error;
  }
  return new TransactionRollbackFailedError({
    original: bodyFailure.error,
    rollbackError: caught,
  });
}

/**
 * Runs `body` in a transaction (a savepoint when `executor` is already a transaction). On success
 * returns the body's result. When the body throws and the rollback succeeds, re-throws the body's
 * error unchanged (identity preserved). When the rollback (or rollback to savepoint) itself fails,
 * which happens when the connection is gone, throws TransactionRollbackFailedError with
 * the body's error as `cause` and the rollback's error as `rollbackError`. Isolation `config` is only
 * valid at the top level: a savepoint cannot change it (InvalidLoaderArgumentError).
 */
export async function withTransaction<Result>(
  executor: DatabaseExecutor,
  body: (transaction: DatabaseTransaction) => Promise<Result>,
  config?: PgTransactionConfig,
): Promise<Result> {
  if (config !== undefined && is(executor, PgTransaction)) {
    throw new InvalidLoaderArgumentError(
      'withTransaction: a nested transaction (savepoint) cannot set isolation or access mode; pass config only at the top level',
    );
  }
  // Written once, by this call's own body wrapper, and read only after Drizzle has settled.
  let bodyFailure: { readonly error: unknown } | undefined;
  const wrappedBody = async (transaction: DatabaseTransaction): Promise<Result> => {
    try {
      return await body(transaction);
    } catch (error) {
      bodyFailure = { error };
      throw error;
    }
  };
  try {
    return await executor.transaction(wrappedBody, config);
  } catch (caught) {
    throw classifyTransactionFailure({ caught, bodyFailure });
  }
}
