/**
 * A `Database` that records the SQL of every statement it sends: package-internal support for tests
 * that assert which statements a loader runs.
 */
import { drizzle } from 'drizzle-orm/node-postgres';
import type pg from 'pg';
import type { Database } from '../client.js';
import * as schema from '../schema/index.js';

/** A database over an existing pool, plus the statements it has sent so far, in order. */
export interface RecordingDatabase {
  readonly db: Database;
  /** The SQL text of each statement sent through `db` so far. */
  statements(): ReadonlyArray<string>;
}

/** Wraps `pool` in a Drizzle database whose logger records each statement's SQL text. */
export function createRecordingDatabase(pool: pg.Pool): RecordingDatabase {
  const recorded: string[] = [];
  const db = drizzle(pool, {
    schema,
    logger: {
      logQuery(query: string): void {
        recorded.push(query);
      },
    },
  });
  return { db, statements: () => [...recorded] };
}
