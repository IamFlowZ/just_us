import type { DatabaseExecutor } from '@just-us/db';
import { describe, expect, it } from 'vitest';
import { WEB_ERROR_CODES, WebSiteReadFailedError, WebStoredDataInvalidError } from '../errors.js';
import { LEGISLATOR_PAGE_LIMITS } from './legislator-page-limits.js';
import { readSitePages } from './read-site-pages.js';

/**
 * A stand-in database whose snapshot's first select throws `inside`, and whose transaction then
 * throws `rollback` (a broken connection) or, when that is undefined, rethrows what the callback threw.
 */
function failingDatabase(inside: unknown, rollback?: unknown): DatabaseExecutor {
  const snapshot = {
    select: () => {
      throw inside;
    },
  };
  const database = {
    transaction: async (callback: (transaction: unknown) => Promise<unknown>) => {
      try {
        return await callback(snapshot);
      } catch (error) {
        throw rollback ?? error;
      }
    },
  };
  // A test double for the two members readSitePages touches.
  return database as unknown as DatabaseExecutor;
}

describe('readSitePages failures', () => {
  it('wraps a database error in WEB_SITE_READ_FAILED with it as the cause', async () => {
    const connectionReset = new Error('Connection terminated unexpectedly');
    const failure = await readSitePages(
      failingDatabase(connectionReset),
      LEGISLATOR_PAGE_LIMITS,
    ).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(WebSiteReadFailedError);
    expect((failure as WebSiteReadFailedError).code).toBe(WEB_ERROR_CODES.WEB_SITE_READ_FAILED);
    expect((failure as WebSiteReadFailedError).cause).toBe(connectionReset);
    expect((failure as WebSiteReadFailedError).rollbackError).toBeUndefined();
  });

  it('reports the original error, not the rollback failure that the driver throws instead', async () => {
    const original = new Error('canceling statement due to statement timeout');
    const rollback = new Error('Client was closed and is not queryable');
    const failure = await readSitePages(
      failingDatabase(original, rollback),
      LEGISLATOR_PAGE_LIMITS,
    ).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(WebSiteReadFailedError);
    expect((failure as WebSiteReadFailedError).cause).toBe(original);
    expect((failure as WebSiteReadFailedError).rollbackError).toBe(rollback);
    expect((failure as Error).message).toContain('statement timeout');
    expect((failure as Error).message).toContain('rollback failed');
  });

  it("passes the read model's own typed errors through unchanged, even past a failed rollback", async () => {
    const stored = new WebStoredDataInvalidError(
      { table: 'bills', naturalKey: 'hr-1-119', column: "raw->'sponsors'->0" },
      'does not match its recorded shape',
    );
    await expect(
      readSitePages(failingDatabase(stored, new Error('rollback failed')), LEGISLATOR_PAGE_LIMITS),
    ).rejects.toBe(stored);
  });

  it('rejects bad limits before opening a transaction', async () => {
    await expect(
      readSitePages(failingDatabase(new Error('unreached')), {
        sponsorshipsPerRole: 0,
        recentVotes: 1,
      }),
    ).rejects.toThrow(RangeError);
  });
});
