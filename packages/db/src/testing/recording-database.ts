/**
 * A `Database` that records every statement it sends, with its bind parameters: support for tests
 * that assert which statements a loader or reader runs (and for EXPLAIN-ing exactly those).
 */
import { drizzle } from 'drizzle-orm/node-postgres';
import type pg from 'pg';
import { attachCheckedOutClientErrorListener, type Database } from '../client.js';
import * as schema from '../schema/index.js';

/** One statement as Drizzle sent it: the SQL text and its bind parameters, in order. */
export interface RecordedStatement {
  readonly sql: string;
  readonly params: ReadonlyArray<unknown>;
}

/** A database over an existing pool, plus the statements it has sent so far, in order. */
export interface RecordingDatabase {
  readonly db: Database;
  /** The SQL text of each statement sent through `db` so far. */
  statements(): ReadonlyArray<string>;
  /** Each statement sent through `db` so far, with its parameters. */
  recordedStatements(): ReadonlyArray<RecordedStatement>;
  /** Forgets everything recorded so far (e.g. after a test's setup inserts). */
  clear(): void;
}

/** Wraps `pool` in a Drizzle database whose logger records each statement's SQL text and parameters. */
export function createRecordingDatabase(pool: pg.Pool): RecordingDatabase {
  // The one mutable buffer is private to this recorder; readers get copies.
  const recorded: RecordedStatement[] = [];
  // Same crash guard as createDatabase (a no-op when the pool came from it).
  attachCheckedOutClientErrorListener(pool);
  const db = drizzle(pool, {
    schema,
    logger: {
      logQuery(query: string, params: unknown[]): void {
        recorded.push(Object.freeze({ sql: query, params: Object.freeze([...params]) }));
      },
    },
  });
  return {
    db,
    statements: () => recorded.map((statement) => statement.sql),
    recordedStatements: () => [...recorded],
    clear: () => {
      recorded.length = 0;
    },
  };
}
