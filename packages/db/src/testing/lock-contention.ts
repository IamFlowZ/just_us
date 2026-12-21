/**
 * Deterministic lock contention for integration tests. Two writers started together interleave
 * differently from run to run, so a race test that relies on timing passes or fails by luck.
 * `runWritersBehindLocks` takes the luck out: holder transactions lock the contested rows first, the
 * writers start and block behind them, and the holders commit one stage at a time, each only once
 * every writer still running is blocked again. Which writer holds which lock when the next stage
 * opens is then the same on every run.
 */
import { setTimeout as delay } from 'node:timers/promises';
import { sql } from 'drizzle-orm';
import {
  createDatabase,
  type Database,
  type DatabaseExecutor,
  type DatabaseHandle,
} from '../client.js';
import { withTransaction } from '../with-transaction.js';

/** How long `runWritersBehindLocks` waits, each time, for the writers to block. */
export const DEFAULT_LOCK_WAIT_TIMEOUT_MILLIS = 5_000;
/** How often the observer asks the lock manager who is blocked. */
const LOCK_WAIT_POLL_INTERVAL_MILLIS = 10;
/** Holders, writers, and the observer each get a pool of exactly one connection. */
const CONNECTIONS_PER_PARTICIPANT = 1;

/** Options of `runWritersBehindLocks`. */
export interface RunWritersBehindLocksOptions<TResult> {
  /** Every participant (holders, writers, observer) opens its own connection here. */
  readonly connectionString: string;
  /**
   * Lock-taking steps, e.g. `select ... for update` on some of the contested rows. Each runs in its
   * own holder transaction before any writer starts, and the holders commit in this order.
   */
  readonly lockStages: ReadonlyArray<(transaction: DatabaseExecutor) => Promise<unknown>>;
  /** The competing writers, each given a database whose pool is one dedicated connection. */
  readonly writers: ReadonlyArray<(database: Database) => Promise<TResult>>;
  /** How long to wait, each time, for the writers to block. */
  readonly lockWaitTimeoutMillis?: number;
}

interface Signal {
  readonly fired: Promise<void>;
  fire(): void;
}

function createSignal(): Signal {
  let fire: () => void = () => undefined;
  const fired = new Promise<void>((resolve) => {
    fire = resolve;
  });
  return { fired, fire };
}

/** Locks held by an open holder transaction. */
interface HeldLocks {
  /** Commits the holder, which releases its locks, and waits for the commit. Idempotent. */
  release(): Promise<void>;
}

/** Runs `takeLocks` in a transaction on `database` and keeps the transaction open until released. */
async function holdLocksUntilReleased(
  database: Database,
  takeLocks: (transaction: DatabaseExecutor) => Promise<unknown>,
): Promise<HeldLocks> {
  const locksTaken = createSignal();
  const releaseRequested = createSignal();
  const holding = withTransaction(database, async (transaction) => {
    await takeLocks(transaction);
    locksTaken.fire();
    await releaseRequested.fired;
  });
  // If taking the locks fails, `holding` settles first: surface that instead of waiting forever.
  await Promise.race([locksTaken.fired, holding]);
  return {
    release: async () => {
      releaseRequested.fire();
      await holding;
    },
  };
}

async function readBackendPid(handle: DatabaseHandle): Promise<number> {
  const result = await handle.pool.query<{ readonly pid: number }>(
    'select pg_backend_pid() as pid',
  );
  const backendPid = result.rows[0]?.pid;
  if (backendPid === undefined) {
    throw new Error('select pg_backend_pid() returned no row');
  }
  return backendPid;
}

interface BackendLockState extends Record<string, unknown> {
  readonly pid: number;
  readonly state: string | null;
  readonly wait_event: string | null;
  readonly blocked_by: ReadonlyArray<number>;
}

interface WaitForWritersOptions {
  /** Pids of writers whose call has already returned or thrown. */
  readonly finishedPids: ReadonlySet<number>;
  /** Before the first stage opens a finished writer is an error: it never contended. */
  readonly finishedCounts: boolean;
  readonly timeoutMillis: number;
}

/**
 * Resolves once every writer is blocked by another backend's lock (or, when `finishedCounts`, has
 * finished). Asks `pg_blocking_pids`, which reflects a lock grant the moment the holder commits,
 * rather than `pg_stat_activity.wait_event`, which a woken backend clears only once it runs.
 */
async function waitForWritersToBlock(
  observer: DatabaseExecutor,
  writerPids: ReadonlyArray<number>,
  options: WaitForWritersOptions,
): Promise<void> {
  const deadline = Date.now() + options.timeoutMillis;
  let lastSeen: ReadonlyArray<BackendLockState> = [];
  while (Date.now() < deadline) {
    const finishedTooEarly = writerPids.filter(
      (pid) => !options.finishedCounts && options.finishedPids.has(pid),
    );
    if (finishedTooEarly.length > 0) {
      throw new Error(
        `Writer backends ${finishedTooEarly.join(', ')} finished before any lock stage was released, so they never contended: make each writer touch a held row`,
      );
    }
    const states = await observer.execute<BackendLockState>(
      sql`select pid, state, wait_event, pg_blocking_pids(pid) as blocked_by from pg_stat_activity where pid = any(${sql.param([...writerPids])})`,
    );
    lastSeen = states.rows;
    const blocked = new Set(
      lastSeen.filter((backend) => backend.blocked_by.length > 0).map((backend) => backend.pid),
    );
    const settled = writerPids.every(
      (pid) => blocked.has(pid) || (options.finishedCounts && options.finishedPids.has(pid)),
    );
    if (settled) {
      return;
    }
    await delay(LOCK_WAIT_POLL_INTERVAL_MILLIS);
  }
  throw new Error(
    `Writer backends ${writerPids.join(', ')} were not all blocked after ${options.timeoutMillis} ms; last seen: ${JSON.stringify(lastSeen)}`,
  );
}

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

/** The rejection reasons among `results`, each error once. */
function distinctFailures(results: ReadonlyArray<PromiseSettledResult<unknown>>): unknown[] {
  return [
    ...new Set(results.flatMap((result) => (result.status === 'rejected' ? [result.reason] : []))),
  ];
}

/** What the choreography needs from `runWritersBehindLocks`: where to connect and register. */
interface ChoreographyResources {
  /** Opens a one-connection handle that the caller closes on every exit path. */
  readonly connect: () => DatabaseHandle;
  /** Every holder taken so far; the caller releases them all on every exit path. */
  readonly holders: HeldLocks[];
}

/** Steps 1 to 3 of `runWritersBehindLocks`; the caller owns releasing holders and closing handles. */
async function runChoreography<TResult>(
  options: RunWritersBehindLocksOptions<TResult>,
  timeoutMillis: number,
  resources: ChoreographyResources,
): Promise<ReadonlyArray<TResult>> {
  const { connect, holders } = resources;
  const observer = connect().db;
  for (const takeLocks of options.lockStages) {
    holders.push(await holdLocksUntilReleased(connect().db, takeLocks));
  }
  const writers: Array<{
    readonly write: (database: Database) => Promise<TResult>;
    readonly handle: DatabaseHandle;
    readonly backendPid: number;
  }> = [];
  for (const write of options.writers) {
    const handle = connect();
    writers.push({ write, handle, backendPid: await readBackendPid(handle) });
  }
  const writerPids = writers.map(({ backendPid }) => backendPid);
  const finishedPids = new Set<number>();
  const running = Promise.allSettled(
    writers.map(({ write, handle, backendPid }) =>
      write(handle.db).finally(() => {
        finishedPids.add(backendPid);
      }),
    ),
  );

  let choreographyFailure: { readonly error: unknown } | undefined;
  try {
    await waitForWritersToBlock(observer, writerPids, {
      finishedPids,
      finishedCounts: false,
      timeoutMillis,
    });
    for (const [stageIndex, holder] of holders.entries()) {
      await holder.release();
      if (stageIndex < holders.length - 1) {
        await waitForWritersToBlock(observer, writerPids, {
          finishedPids,
          finishedCounts: true,
          timeoutMillis,
        });
      }
    }
  } catch (error) {
    choreographyFailure = { error };
  } finally {
    // No-ops for stages already released; after a failure, lets the writers run to the end. A
    // release that fails is reported once, by runWritersBehindLocks.
    await Promise.allSettled(holders.map((holder) => holder.release()));
  }

  const settled = await running;
  const writerFailure = settled.find((result) => result.status === 'rejected');
  if (writerFailure !== undefined) {
    throw writerFailure.reason;
  }
  if (choreographyFailure !== undefined) {
    throw choreographyFailure.error;
  }
  return settled.flatMap((result) => (result.status === 'fulfilled' ? [result.value] : []));
}

/**
 * Runs `writers` lined up behind held locks and releases the locks stage by stage:
 *
 * 1. One holder transaction per entry of `lockStages` takes its locks.
 * 2. Every writer starts on its own connection; all must block before anything is released.
 * 3. The holders commit in order. After each commit but the last, the helper waits until every
 *    writer still running is blocked again, so the writers woken by that stage have taken what they
 *    could before the next stage opens.
 *
 * Resolves with each writer's result, in `writers` order, once all have finished. If a writer
 * failed (e.g. a deadlock, SQLSTATE 40P01), rejects with the first failure; that takes precedence
 * over a failure of the choreography itself. Connections are closed only after every writer settled.
 *
 * Every holder transaction already open is committed (released) before the helper closes its
 * connections, on every exit path: a later lock stage that throws, a writer connection or
 * `pg_backend_pid()` read that fails, or a choreography failure. The first error is rethrown at
 * once. If releasing a holder (or closing a connection) also fails, both are thrown as an
 * `AggregateError`, the original first, as `withSessionAdvisoryLock` does.
 */
export async function runWritersBehindLocks<TResult>(
  options: RunWritersBehindLocksOptions<TResult>,
): Promise<ReadonlyArray<TResult>> {
  const timeoutMillis = options.lockWaitTimeoutMillis ?? DEFAULT_LOCK_WAIT_TIMEOUT_MILLIS;
  const handles: DatabaseHandle[] = [];
  const holders: HeldLocks[] = [];
  const connect = (): DatabaseHandle => {
    const handle = createDatabase({
      connectionString: options.connectionString,
      maxConnections: CONNECTIONS_PER_PARTICIPANT,
    });
    handles.push(handle);
    return handle;
  };

  const outcome = await settle(() => runChoreography(options, timeoutMillis, { connect, holders }));
  // A holder still open keeps its client checked out, and pool.end() would wait for it forever:
  // commit every holder first (no-ops for those already released), then close the connections.
  const released = await Promise.allSettled(holders.map((holder) => holder.release()));
  const closed = await Promise.allSettled(handles.map((handle) => handle.close()));
  const cleanupFailures = distinctFailures([...released, ...closed]).filter(
    (error) => outcome.ok || error !== outcome.error,
  );

  if (!outcome.ok) {
    if (cleanupFailures.length > 0) {
      throw new AggregateError(
        [outcome.error, ...cleanupFailures],
        'runWritersBehindLocks failed, and releasing its locks or connections failed too',
      );
    }
    throw outcome.error;
  }
  const [onlyCleanupFailure, ...moreCleanupFailures] = cleanupFailures;
  if (onlyCleanupFailure !== undefined) {
    throw moreCleanupFailures.length === 0
      ? onlyCleanupFailure
      : new AggregateError(cleanupFailures, 'Releasing the locks or connections failed');
  }
  return outcome.value;
}
