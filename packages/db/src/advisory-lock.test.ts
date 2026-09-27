import { describe, expect, it } from 'vitest';
import { type AdvisoryLockClient, withSessionAdvisoryLock } from './advisory-lock.js';

const LOCK_KEY = 42;

interface FakeClient extends AdvisoryLockClient {
  readonly statements: ReadonlyArray<string>;
  readonly releases: ReadonlyArray<boolean>;
}

/** Records statements and releases; fails the lock or unlock statement when told to. */
function fakeClient(failures: { readonly lock?: Error; readonly unlock?: Error } = {}): FakeClient {
  const statements: string[] = [];
  const releases: boolean[] = [];
  return {
    statements,
    releases,
    async query(text: string): Promise<unknown> {
      statements.push(text);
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
    },
  };
}

describe('withSessionAdvisoryLock', () => {
  it('runs the work between lock and unlock and returns the client to the pool', async () => {
    const client = fakeClient();
    const result = await withSessionAdvisoryLock(client, LOCK_KEY, async () => {
      expect(client.statements).toEqual(['select pg_advisory_lock($1)']);
      return 'migrated';
    });

    expect(result).toBe('migrated');
    expect(client.statements).toEqual([
      'select pg_advisory_lock($1)',
      'select pg_advisory_unlock($1)',
    ]);
    expect(client.releases).toEqual([false]);
  });

  it("rethrows the work's error after unlocking", async () => {
    const client = fakeClient();
    const workError = new Error('migration 0001 failed');

    await expect(
      withSessionAdvisoryLock(client, LOCK_KEY, () => Promise.reject(workError)),
    ).rejects.toBe(workError);
    expect(client.statements).toContain('select pg_advisory_unlock($1)');
    expect(client.releases).toEqual([false]);
  });

  it('throws both errors, work first, when the work and the unlock fail', async () => {
    const workError = new Error('migration 0001 failed');
    const unlockError = new Error('connection terminated');
    const client = fakeClient({ unlock: unlockError });

    const failure: unknown = await withSessionAdvisoryLock(client, LOCK_KEY, () =>
      Promise.reject(workError),
    ).catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(AggregateError);
    expect((failure as AggregateError).errors).toEqual([workError, unlockError]);
    expect(client.releases).toEqual([true]);
  });

  it('throws the unlock error when only the unlock fails, destroying the connection', async () => {
    const unlockError = new Error('connection terminated');
    const client = fakeClient({ unlock: unlockError });

    await expect(withSessionAdvisoryLock(client, LOCK_KEY, async () => 'done')).rejects.toBe(
      unlockError,
    );
    expect(client.releases).toEqual([true]);
  });

  it('never runs the work when the lock cannot be taken', async () => {
    const lockError = new Error('statement timeout');
    const client = fakeClient({ lock: lockError });
    const work = async (): Promise<string> => {
      throw new Error('must not run');
    };

    await expect(withSessionAdvisoryLock(client, LOCK_KEY, work)).rejects.toBe(lockError);
    expect(client.statements).toEqual(['select pg_advisory_lock($1)']);
    expect(client.releases).toEqual([true]);
  });
});
