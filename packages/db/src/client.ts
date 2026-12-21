/**
 * Database client factory. Env-agnostic: callers (scripts, CLIs, tests) read DATABASE_URL and
 * pass the connection string in.
 */
import type { ExtractTablesWithRelations } from 'drizzle-orm';
import { drizzle, type NodePgDatabase, type NodePgQueryResultHKT } from 'drizzle-orm/node-postgres';
import type { PgDatabase } from 'drizzle-orm/pg-core';
import pg from 'pg';
import * as schema from './schema/index.js';

/** The full schema module: every table and enum, as passed to `drizzle()`. */
export type DatabaseSchema = typeof schema;

/** The Drizzle database bound to the full schema. */
export type Database = NodePgDatabase<DatabaseSchema>;

/**
 * What loaders and seeds accept: either a `Database` or a transaction handle obtained from
 * `withTransaction()`. Passing a transaction lets the caller own the transaction boundary
 * (design rule 2: child sets are replaced inside the parent's transaction).
 */
export type DatabaseExecutor = PgDatabase<
  NodePgQueryResultHKT,
  DatabaseSchema,
  ExtractTablesWithRelations<DatabaseSchema>
>;

/** Default `pg.Pool` size. */
export const DEFAULT_MAX_CONNECTIONS = 10;
/** Default wait for a pooled connection before failing. */
export const DEFAULT_CONNECTION_TIMEOUT_MILLIS = 5_000;

/** Pools that already carry the checked-out-client listener, so attaching twice is a no-op. */
const poolsWithClientErrorListener = new WeakSet<pg.Pool>();

/**
 * Deliberately empty. The error this event carries is never lost: the in-flight query (or the next
 * one on this client) rejects with it, and that rejection reaches the caller. The listener exists
 * only so Node does not treat the event as unhandled.
 */
function absorbClientErrorEvent(): void {}

/**
 * pg-pool removes its own idle `error` listener while a client is checked out, so a backend that dies
 * mid-query or mid-transaction emits an unhandled `error` event and crashes the process. The failure
 * itself always reaches the caller: the in-flight or next query rejects with it. This listener only
 * stops the crash. pg-pool then removes the dead client from the pool on release (`!client._queryable`).
 * Idempotent per pool.
 */
export function attachCheckedOutClientErrorListener(pool: pg.Pool): void {
  if (poolsWithClientErrorListener.has(pool)) {
    return;
  }
  poolsWithClientErrorListener.add(pool);
  pool.on('connect', (client) => {
    client.on('error', absorbClientErrorEvent);
  });
}

/** Options for `createDatabase`. */
export interface CreateDatabaseOptions {
  readonly connectionString: string;
  /** Pool size; must be at least 2 when `applyMigrations` is used (it holds a lock connection). */
  readonly maxConnections?: number;
  /** How long to wait for a connection before failing; keeps unreachable databases from hanging. */
  readonly connectionTimeoutMillis?: number;
  /**
   * Let the process exit once every pooled client is idle, without calling `close()`. For processes
   * that cannot reach a close hook (the web build: Astro bundles the module that owns the pool).
   */
  readonly allowExitOnIdle?: boolean;
  /** How long an idle client stays in the pool before it is closed (pg's default: 10 s). */
  readonly idleTimeoutMillis?: number;
}

/** A database plus the pool behind it, so callers can close it or take raw connections. */
export interface DatabaseHandle {
  readonly db: Database;
  readonly pool: pg.Pool;
  /** Drains the pool. Idempotent enough for `finally` blocks. */
  close(): Promise<void>;
}

/**
 * Creates a `pg.Pool` and a Drizzle database over it.
 *
 * The pool emits `error` for idle clients that lose their connection; long-running processes
 * should attach a listener via `handle.pool.on('error', ...)`, otherwise Node treats it as an
 * uncaught exception (fail fast, which is what the CLIs want). Checked-out clients get their own
 * listener (`attachCheckedOutClientErrorListener`): their failures always reach the caller as a
 * rejected query, so the event itself must not crash the process.
 */
export function createDatabase(options: CreateDatabaseOptions): DatabaseHandle {
  const pool = new pg.Pool({
    connectionString: options.connectionString,
    max: options.maxConnections ?? DEFAULT_MAX_CONNECTIONS,
    connectionTimeoutMillis: options.connectionTimeoutMillis ?? DEFAULT_CONNECTION_TIMEOUT_MILLIS,
    ...(options.allowExitOnIdle === undefined ? {} : { allowExitOnIdle: options.allowExitOnIdle }),
    ...(options.idleTimeoutMillis === undefined
      ? {}
      : { idleTimeoutMillis: options.idleTimeoutMillis }),
  });
  attachCheckedOutClientErrorListener(pool);
  const db = drizzle(pool, { schema });
  return {
    db,
    pool,
    close: () => pool.end(),
  };
}
