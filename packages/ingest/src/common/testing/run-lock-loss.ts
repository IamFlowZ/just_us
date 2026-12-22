/**
 * Test support (never imported by production code), M1-16: losing the run lock mid-run. A stand-in
 * signal for the unlocked cores, and, for runs under the real lock, a way to kill the backend holding
 * it and to know when the process has noticed (the lock connection's `error` event, the same event
 * `withTryAdvisoryLock` aborts its signal on).
 */
import type { DatabaseHandle } from '@just-us/db';
import type { PoolClient } from 'pg';
import { IngestRunLockLostError } from '../errors.js';

/** The connection error a terminated lock backend produces, as `cause`. */
export const TERMINATED_CONNECTION_MESSAGE = 'Connection terminated unexpectedly';

/** The prefix of `ingest_runs.error` for a run that lost its lock. */
export const LOCK_LOST_RUN_ERROR_PREFIX = 'INGEST_RUN_LOCK_LOST: ';

/** A controller standing in for the run lock's signal; `lose()` aborts it as the lock helper would. */
export interface FakeRunLock {
  readonly signal: AbortSignal;
  readonly lose: () => void;
}

/** A fake run lock for `lockKey`: `lose()` aborts with IngestRunLockLostError, like the real one. */
export function createFakeRunLock(lockKey: number): FakeRunLock {
  const controller = new AbortController();
  return {
    signal: controller.signal,
    lose: () =>
      controller.abort(
        new IngestRunLockLostError(lockKey, new Error(TERMINATED_CONNECTION_MESSAGE)),
      ),
  };
}

/** A pool whose next checked-out client reports its connection loss through `connectionLost`. */
export interface ObservedLockPool {
  readonly pool: DatabaseHandle['pool'];
  /** Resolves when the first client checked out of `pool` (the lock connection) emits `error`. */
  readonly connectionLost: Promise<void>;
}

/**
 * Wraps `pool` so the first `connect()` (the one `withTryAdvisoryLock` makes) also gets a listener
 * on `error`. Registered before the lock helper's own, so when `connectionLost` resolves the run's
 * signal has already aborted. Every other member is the real pool's.
 */
export function observeLockConnection(pool: DatabaseHandle['pool']): ObservedLockPool {
  let markLost: () => void = () => undefined;
  const connectionLost = new Promise<void>((resolve) => {
    markLost = resolve;
  });
  let observed = false;
  const connect = async (): Promise<PoolClient> => {
    const client = await pool.connect();
    if (!observed) {
      observed = true;
      client.once('error', () => markLost());
    }
    return client;
  };
  const proxied = new Proxy(pool, {
    get(target, property) {
      if (property === 'connect') {
        return connect;
      }
      const value: unknown = Reflect.get(target, property, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  return { pool: proxied, connectionLost };
}

/**
 * The granted-hold filter of session advisory lock `$1`/`$2` in this database. A single bigint key is
 * stored as classid (high 32 bits) and objid (low 32 bits) with objsubid 1. pg_locks is cluster-wide:
 * the database filter keeps other test databases' (and other worktrees') runs out of it.
 */
const RUN_LOCK_HOLDERS_WHERE = `locktype = 'advisory' and granted and objsubid = 1
  and classid = $1 and objid = $2
  and database = (select oid from pg_database where datname = current_database())`;

function lockKeyParameters(lockKey: number): readonly [number, number] {
  return [Math.floor(lockKey / 2 ** 32), lockKey % 2 ** 32];
}

/** The backend pids holding session advisory lock `lockKey` in the pool's database. */
export async function runLockHolderPids(
  pool: DatabaseHandle['pool'],
  lockKey: number,
): Promise<readonly number[]> {
  const result = await pool.query<{ readonly pid: number }>(
    `select pid from pg_locks where ${RUN_LOCK_HOLDERS_WHERE}`,
    [...lockKeyParameters(lockKey)],
  );
  return result.rows.map((row) => row.pid);
}

/**
 * Only databases named `*_test` (TEST_DATABASE_NAME_SUFFIX): the kill can never reach
 * `justus_production` or the dev database, even if the helper is handed the wrong pool.
 */
const TEST_DATABASE_NAME_PATTERN = String.raw`'%\_test'`;

/**
 * Terminates the backend holding session advisory lock `lockKey` in the pool's database through a
 * separate pooled connection, and returns how many backends were terminated (1 when a run holds it;
 * 0 outside a `*_test` database).
 */
export async function terminateRunLockHolder(
  pool: DatabaseHandle['pool'],
  lockKey: number,
): Promise<number> {
  const result = await pool.query<{ readonly terminated: boolean }>(
    `select pg_terminate_backend(pid) as terminated from pg_locks
      where ${RUN_LOCK_HOLDERS_WHERE} and current_database() like ${TEST_DATABASE_NAME_PATTERN}`,
    [...lockKeyParameters(lockKey)],
  );
  return result.rows.filter((row) => row.terminated).length;
}
