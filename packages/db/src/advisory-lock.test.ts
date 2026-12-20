import { describe, expect, it } from 'vitest';
import {
  ADVISORY_LOCK_CONNECTION_CHECK_MILLIS,
  ADVISORY_LOCK_DEADLINE_GRACE_MILLIS,
  type AdvisoryLockClient,
  type AdvisoryLockWait,
  acquireSessionAdvisoryLock,
  LOCK_NOT_AVAILABLE_SQLSTATE,
  withSessionAdvisoryLock,
} from './advisory-lock.js';
import { AdvisoryLockTimeoutError } from './errors.js';

const LOCK_KEY = 42;
const WAIT: AdvisoryLockWait = {
  timeoutMillis: 200,
  lockName: 'the migration lock',
  remedy: 'find the other migrating session',
};

/** The statements a successful bounded lock wait sends, in order. */
const LOCK_SEQUENCE = [
  'begin',
  "select pg_backend_pid() as pid, set_config('lock_timeout', $1, true), set_config('client_connection_check_interval', $2, true)",
  'select pg_advisory_lock($1)',
  'commit',
] as const;
const UNLOCK = 'select pg_advisory_unlock($1)';

interface RecordedQuery {
  readonly text: string;
  readonly values: ReadonlyArray<unknown>;
}

interface FakeClient extends AdvisoryLockClient {
  readonly queries: ReadonlyArray<RecordedQuery>;
  readonly statements: () => ReadonlyArray<string>;
  readonly releases: ReadonlyArray<boolean>;
}

/** A pg error as the driver throws it: an Error with a SQLSTATE `code`. */
function postgresError(message: string, code: string): Error {
  return Object.assign(new Error(message), { code });
}

const FAKE_BACKEND_PID = 4242;

/** A control connection that records what it was asked to run, and optionally fails. */
function fakeControl(failure?: Error): {
  readonly queries: Array<{ readonly text: string; readonly values: ReadonlyArray<unknown> }>;
  query(text: string, values: unknown[]): Promise<unknown>;
} {
  const queries: Array<{ readonly text: string; readonly values: ReadonlyArray<unknown> }> = [];
  return {
    queries,
    async query(text: string, values: unknown[]): Promise<unknown> {
      queries.push({ text, values });
      if (failure !== undefined) {
        throw failure;
      }
      return undefined;
    },
  };
}

/**
 * Records statements and releases; fails the lock or unlock statement when told to, or leaves the
 * lock call unanswered (until the client is destroyed) to stand for a wedged wait.
 */
function fakeClient(
  failures: {
    readonly lock?: Error;
    readonly unlock?: Error;
    readonly lockNeverAnswers?: boolean;
  } = {},
): FakeClient {
  const queries: RecordedQuery[] = [];
  const releases: boolean[] = [];
  const destroyed: Array<() => void> = [];
  return {
    queries,
    statements: () => queries.map(({ text }) => text),
    releases,
    async query(text: string, values: unknown[]): Promise<unknown> {
      queries.push({ text, values });
      if (text.includes('pg_backend_pid()')) {
        return { rows: [{ pid: FAKE_BACKEND_PID }] };
      }
      if (text.includes('pg_advisory_lock(') && failures.lockNeverAnswers === true) {
        return new Promise((_resolve, reject) => {
          destroyed.push(() => reject(new Error('Connection terminated')));
        });
      }
      if (text.includes('pg_advisory_lock(') && failures.lock !== undefined) {
        throw failures.lock;
      }
      if (text.includes('pg_advisory_unlock(') && failures.unlock !== undefined) {
        throw failures.unlock;
      }
      return undefined;
    },
    release(destroy = false): void {
      releases.push(destroy);
      if (destroy) {
        for (const fail of destroyed) {
          fail();
        }
      }
    },
  };
}

describe('acquireSessionAdvisoryLock (M1-09 A14)', () => {
  it('bounds the wait with a transaction-local lock_timeout around the lock call only', async () => {
    const client = fakeClient();

    await acquireSessionAdvisoryLock(client, LOCK_KEY, WAIT);

    expect(client.statements()).toEqual([...LOCK_SEQUENCE]);
    // set_config(..., true) is transaction-local: it ends with the commit, the lock does not.
    expect(client.queries[1]?.values).toEqual([
      '200',
      String(ADVISORY_LOCK_CONNECTION_CHECK_MILLIS),
    ]);
    expect(client.queries[2]?.values).toEqual([LOCK_KEY]);
    expect(client.releases).toEqual([]);
  });

  it('turns a 55P03 lock timeout into AdvisoryLockTimeoutError, keeping the original as cause', async () => {
    const lockTimeout = postgresError(
      'canceling statement due to lock timeout',
      LOCK_NOT_AVAILABLE_SQLSTATE,
    );
    const client = fakeClient({ lock: lockTimeout });

    const failure: unknown = await acquireSessionAdvisoryLock(client, LOCK_KEY, WAIT).catch(
      (error: unknown) => error,
    );

    expect(failure).toBeInstanceOf(AdvisoryLockTimeoutError);
    expect((failure as AdvisoryLockTimeoutError).cause).toBe(lockTimeout);
    expect((failure as AdvisoryLockTimeoutError).message).toBe(
      'Timed out after 0.2 s waiting for the migration lock (advisory lock 42): find the other migrating session',
    );
    // No commit after the failed statement: the session is destroyed instead, never pooled.
    expect(client.statements()).toEqual(LOCK_SEQUENCE.slice(0, 3));
    expect(client.releases).toEqual([true]);
  });

  it('destroys the client when the lock call fails with an AggregateError (e.g. a refused reconnect)', async () => {
    const refused = new AggregateError([new Error('ECONNREFUSED')], '');
    const client = fakeClient({ lock: refused });

    await expect(acquireSessionAdvisoryLock(client, LOCK_KEY, WAIT)).rejects.toBe(refused);
    expect(client.releases).toEqual([true]);
  });

  it('passes any other lock failure through unchanged', async () => {
    const terminated = postgresError('terminating connection', '57P01');
    const client = fakeClient({ lock: terminated });

    await expect(acquireSessionAdvisoryLock(client, LOCK_KEY, WAIT)).rejects.toBe(terminated);
    expect(client.releases).toEqual([true]);
  });

  it.each([0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY])(
    'rejects a timeout of %d with RangeError before any statement',
    async (timeoutMillis) => {
      const client = fakeClient();

      await expect(
        acquireSessionAdvisoryLock(client, LOCK_KEY, { ...WAIT, timeoutMillis }),
      ).rejects.toThrow(RangeError);
      expect(client.statements()).toEqual([]);
      expect(client.releases).toEqual([true]);
    },
  );

  it('abandons a wait the server never answers at timeout + grace: terminates the backend and destroys the client', async () => {
    const client = fakeClient({ lockNeverAnswers: true });
    const control = fakeControl();
    // Wall-clock by nature (M2-20): asserts when a timeout or deadline fires, not how fast code
    // runs, so it cannot be calibrated; the bounds sit well clear of the configured time.
    const startedAt = Date.now();

    const failure: unknown = await acquireSessionAdvisoryLock(client, LOCK_KEY, {
      ...WAIT,
      timeoutMillis: 50,
      control,
    }).catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(AdvisoryLockTimeoutError);
    expect(Date.now() - startedAt).toBeGreaterThanOrEqual(
      50 + ADVISORY_LOCK_DEADLINE_GRACE_MILLIS - 20,
    );
    expect(control.queries).toEqual([
      { text: 'select pg_terminate_backend($1)', values: [FAKE_BACKEND_PID] },
    ]);
    expect(client.releases).toEqual([true]);
  });

  it('abandons the wait as soon as the signal aborts, keeping the abort reason as cause', async () => {
    const client = fakeClient({ lockNeverAnswers: true });
    const control = fakeControl();
    const abort = new AbortController();
    const reason = new Error('the file is closing');

    const pending = acquireSessionAdvisoryLock(client, LOCK_KEY, {
      ...WAIT,
      timeoutMillis: 60_000,
      signal: abort.signal,
      control,
    }).catch((error: unknown) => error);
    await new Promise((resolve) => setTimeout(resolve, 20));
    abort.abort(reason);
    const failure = await pending;

    expect(failure).toBeInstanceOf(AdvisoryLockTimeoutError);
    expect((failure as AdvisoryLockTimeoutError).cause).toBe(reason);
    // Aborted early: the message must not claim the 60 s limit ran out.
    expect((failure as AdvisoryLockTimeoutError).message).toMatch(
      /^Gave up waiting for the migration lock after \d+\.\d s, before its 60 s limit \(advisory lock 42\)/,
    );
    expect(control.queries).toHaveLength(1);
    expect(client.releases).toEqual([true]);
  });

  it('reports a failed termination beside the timeout, and still destroys the client', async () => {
    const client = fakeClient({ lockNeverAnswers: true });
    const refused = new Error('permission denied to terminate process');
    const abort = new AbortController();
    abort.abort(new Error('closing'));

    const failure: unknown = await acquireSessionAdvisoryLock(client, LOCK_KEY, {
      ...WAIT,
      signal: abort.signal,
      control: fakeControl(refused),
    }).catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(AggregateError);
    expect((failure as AggregateError).errors[0]).toBeInstanceOf(AdvisoryLockTimeoutError);
    expect((failure as AggregateError).errors[1]).toBe(refused);
    expect(client.releases).toEqual([true]);
  });
});

describe('withSessionAdvisoryLock', () => {
  it('runs the work between lock and unlock and returns the client to the pool', async () => {
    const client = fakeClient();
    const result = await withSessionAdvisoryLock(client, LOCK_KEY, WAIT, async () => {
      expect(client.statements()).toEqual([...LOCK_SEQUENCE]);
      return 'migrated';
    });

    expect(result).toBe('migrated');
    expect(client.statements()).toEqual([...LOCK_SEQUENCE, UNLOCK]);
    expect(client.releases).toEqual([false]);
  });

  it("rethrows the work's error after unlocking", async () => {
    const client = fakeClient();
    const workError = new Error('migration 0001 failed');

    await expect(
      withSessionAdvisoryLock(client, LOCK_KEY, WAIT, () => Promise.reject(workError)),
    ).rejects.toBe(workError);
    expect(client.statements()).toContain(UNLOCK);
    expect(client.releases).toEqual([false]);
  });

  it('throws both errors, work first, when the work and the unlock fail', async () => {
    const workError = new Error('migration 0001 failed');
    const unlockError = new Error('connection terminated');
    const client = fakeClient({ unlock: unlockError });

    const failure: unknown = await withSessionAdvisoryLock(client, LOCK_KEY, WAIT, () =>
      Promise.reject(workError),
    ).catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(AggregateError);
    expect((failure as AggregateError).errors).toEqual([workError, unlockError]);
    expect(client.releases).toEqual([true]);
  });

  it('throws the unlock error when only the unlock fails, destroying the connection', async () => {
    const unlockError = new Error('connection terminated');
    const client = fakeClient({ unlock: unlockError });

    await expect(withSessionAdvisoryLock(client, LOCK_KEY, WAIT, async () => 'done')).rejects.toBe(
      unlockError,
    );
    expect(client.releases).toEqual([true]);
  });

  it('never runs the work when the lock cannot be taken, and destroys the connection', async () => {
    const lockError = postgresError('statement timeout', '57014');
    const client = fakeClient({ lock: lockError });
    const work = async (): Promise<string> => {
      throw new Error('must not run');
    };

    await expect(withSessionAdvisoryLock(client, LOCK_KEY, WAIT, work)).rejects.toBe(lockError);
    expect(client.statements()).toEqual(LOCK_SEQUENCE.slice(0, 3));
    expect(client.releases).toEqual([true]);
  });

  it('a lock wait that times out never runs the work, and destroys the connection', async () => {
    const client = fakeClient({
      lock: postgresError('canceling statement due to lock timeout', LOCK_NOT_AVAILABLE_SQLSTATE),
    });
    let ran = false;

    await expect(
      withSessionAdvisoryLock(client, LOCK_KEY, WAIT, async () => {
        ran = true;
      }),
    ).rejects.toBeInstanceOf(AdvisoryLockTimeoutError);
    expect(ran).toBe(false);
    expect(client.releases).toEqual([true]);
  });

  it('an invalid timeout throws RangeError before any statement and still releases the client', async () => {
    const client = fakeClient();

    await expect(
      withSessionAdvisoryLock(client, LOCK_KEY, { ...WAIT, timeoutMillis: 0 }, async () => 'x'),
    ).rejects.toThrow(RangeError);
    expect(client.statements()).toEqual([]);
    expect(client.releases).toEqual([true]);
  });
});
