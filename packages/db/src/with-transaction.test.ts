/**
 * withTransaction's rules without a database (M2-18 U4): fake executors that behave like Drizzle's
 * node-postgres session (run the body; on a throw, roll back and re-throw, or throw the rollback's
 * own error when the rollback fails).
 */
import { PgTransaction } from 'drizzle-orm/pg-core';
import { describe, expect, it } from 'vitest';
import type { DatabaseExecutor } from './client.js';
import {
  DB_ERROR_CODES,
  InvalidLoaderArgumentError,
  rootCauseOf,
  TransactionRollbackFailedError,
} from './errors.js';
import { classifyTransactionFailure, withTransaction } from './with-transaction.js';

interface FakeExecutorBehaviour {
  /** Thrown by the fake ROLLBACK; undefined = the rollback works. */
  readonly rollbackError?: unknown;
  /** Thrown by the fake COMMIT; undefined = the commit works. */
  readonly commitError?: unknown;
}

interface FakeExecutor {
  readonly executor: DatabaseExecutor;
  readonly configs: ReadonlyArray<unknown>;
}

/** Mirrors drizzle-orm/node-postgres session.js `transaction()` (begin; body; commit | rollback). */
function fakeExecutor(
  behaviour: FakeExecutorBehaviour = {},
  prototype: object = Object.prototype,
): FakeExecutor {
  const configs: unknown[] = [];
  const executor = Object.assign(Object.create(prototype) as object, {
    async transaction(body: (transaction: unknown) => Promise<unknown>, config?: unknown) {
      configs.push(config);
      try {
        const result = await body(executor);
        if (behaviour.commitError !== undefined) {
          throw behaviour.commitError;
        }
        return result;
      } catch (error) {
        if (behaviour.rollbackError !== undefined) {
          throw behaviour.rollbackError;
        }
        throw error;
      }
    },
  });
  // A test double for the one member withTransaction touches.
  return { executor: executor as unknown as DatabaseExecutor, configs };
}

function pgError(code: string, message: string): Error {
  return Object.assign(new Error(message), { code });
}

/** What Drizzle wraps a failed statement in: its message carries the SQL and the parameters. */
function drizzleQueryError(query: string, params: readonly unknown[], cause: Error): Error {
  return new Error(`Failed query: ${query}\nparams: ${params.join(',')}`, { cause });
}

describe('withTransaction', () => {
  it('returns the body result and passes the config to the top-level transaction', async () => {
    const fake = fakeExecutor();
    const config = { isolationLevel: 'repeatable read', accessMode: 'read only' } as const;
    await expect(withTransaction(fake.executor, async () => 42, config)).resolves.toBe(42);
    expect(fake.configs).toEqual([config]);
  });

  it('re-throws the body error itself (identity kept) when the rollback works', async () => {
    const original = pgError('23505', 'duplicate key value violates unique constraint');
    const failure = await withTransaction(fakeExecutor().executor, async () => {
      throw original;
    }).catch((error: unknown) => error);
    expect(failure).toBe(original);
  });

  it('wraps the body error when the rollback fails, keeping both errors', async () => {
    const original = drizzleQueryError(
      'insert into bills …',
      ['secret-param'],
      pgError('57P01', 'terminating connection due to administrator command'),
    );
    const rollbackError = drizzleQueryError(
      'rollback',
      [],
      new Error('Connection terminated unexpectedly'),
    );
    const failure = await withTransaction(fakeExecutor({ rollbackError }).executor, async () => {
      throw original;
    }).catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(TransactionRollbackFailedError);
    const wrapped = failure as TransactionRollbackFailedError;
    expect(wrapped.code).toBe(DB_ERROR_CODES.transactionRollbackFailed);
    expect(wrapped.cause).toBe(original);
    expect(wrapped.rollbackError).toBe(rollbackError);
    expect(wrapped.message).toBe(
      'Transaction failed (57P01: terminating connection due to administrator command); rollback also failed (Connection terminated unexpectedly)',
    );
    expect(wrapped.message).not.toContain('Failed query');
    expect(wrapped.message).not.toContain('secret-param');
    expect(wrapped.context).toEqual({ originalCode: '57P01', rollbackCode: null });
  });

  it('wraps once: an outer level re-throws an inner TransactionRollbackFailedError unchanged', async () => {
    const rollbackError = new Error('Client was closed and is not queryable');
    const outer = fakeExecutor({ rollbackError });
    const inner = fakeExecutor({ rollbackError });
    const original = pgError('57P01', 'terminating connection');
    const failure = await withTransaction(outer.executor, () =>
      withTransaction(inner.executor, async () => {
        throw original;
      }),
    ).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(TransactionRollbackFailedError);
    expect((failure as Error).cause).toBe(original);
  });

  it('passes a commit failure through unchanged (the body did not throw)', async () => {
    const commitError = pgError('40001', 'could not serialize access');
    const failure = await withTransaction(
      fakeExecutor({ commitError }).executor,
      async () => 'done',
    ).catch((error: unknown) => error);
    expect(failure).toBe(commitError);
  });

  it('refuses an isolation config on a nested transaction (savepoint) before any statement', async () => {
    const nested = fakeExecutor({}, PgTransaction.prototype);
    await expect(
      withTransaction(nested.executor, async () => 1, { isolationLevel: 'serializable' }),
    ).rejects.toBeInstanceOf(InvalidLoaderArgumentError);
    expect(nested.configs).toEqual([]);
  });

  it('accepts a nested transaction without config', async () => {
    const nested = fakeExecutor({}, PgTransaction.prototype);
    await expect(withTransaction(nested.executor, async () => 'inner')).resolves.toBe('inner');
  });
});

describe('classifyTransactionFailure (the four rows of the design table)', () => {
  const caught = new Error('caught');
  const body = new Error('body');

  it('no body failure → caught unchanged', () => {
    expect(classifyTransactionFailure({ caught, bodyFailure: undefined })).toBe(caught);
  });

  it('caught is the body error → the body error unchanged', () => {
    expect(classifyTransactionFailure({ caught: body, bodyFailure: { error: body } })).toBe(body);
  });

  it('body error already a TransactionRollbackFailedError → it, unchanged', () => {
    const inner = new TransactionRollbackFailedError({ original: body, rollbackError: caught });
    expect(classifyTransactionFailure({ caught, bodyFailure: { error: inner } })).toBe(inner);
  });

  it('otherwise → a new TransactionRollbackFailedError(cause = body, rollbackError = caught)', () => {
    const result = classifyTransactionFailure({ caught, bodyFailure: { error: body } });
    expect(result).toBeInstanceOf(TransactionRollbackFailedError);
    expect((result as TransactionRollbackFailedError).cause).toBe(body);
    expect((result as TransactionRollbackFailedError).rollbackError).toBe(caught);
  });

  it('a non-Error body failure is still wrapped and described', () => {
    const result = classifyTransactionFailure({ caught, bodyFailure: { error: 'thrown string' } });
    expect((result as Error).message).toBe(
      'Transaction failed (thrown string); rollback also failed (caught)',
    );
  });
});

describe('rootCauseOf', () => {
  it('follows the cause chain to the deepest Error and reads its string code', () => {
    const root = pgError('08006', 'connection failure');
    expect(rootCauseOf(new Error('a', { cause: new Error('b', { cause: root }) }))).toEqual({
      message: 'connection failure',
      code: '08006',
    });
  });

  it('stops at depth 8 on a cycle', () => {
    const first = new Error('first');
    const second = new Error('second', { cause: first });
    Object.assign(first, { cause: second });
    expect(['first', 'second']).toContain(rootCauseOf(first).message);
  });

  it('ignores a non-string code and stringifies a non-Error', () => {
    expect(rootCauseOf(Object.assign(new Error('x'), { code: 7 }))).toEqual({
      message: 'x',
      code: null,
    });
    expect(rootCauseOf(undefined)).toEqual({ message: 'undefined', code: null });
  });

  it('escapes control characters in the message', () => {
    expect(rootCauseOf(new Error('a\u0000b')).message).toBe('a\\u0000b');
  });
});
