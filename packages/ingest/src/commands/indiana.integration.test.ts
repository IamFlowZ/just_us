/**
 * M1-09 R1 through the real `ingest indiana` command (M1-13 design §11): with the run lock held on
 * another connection the command exits 1, names the lock, and writes no ingest_runs row. The lock is
 * checked before the first Open States request, so the fake key is never sent anywhere.
 */
import { ingestRuns } from '@just-us/db';
import { describe, expect, it, vi } from 'vitest';
import { withTryAdvisoryLock } from '../common/advisory-lock.js';
import { useIsolatedTestDatabase } from '../federal/testing/isolated-test-database.js';
import { INDIANA_INGEST_ADVISORY_LOCK_KEY } from '../indiana/command/run-indiana-ingest.js';
import { EXIT_CODES } from '../indiana/constants.js';
import { runIndianaCommand } from './indiana.js';

const database = useIsolatedTestDatabase();

describe('runIndianaCommand', () => {
  it('exits 1 while another ingest indiana holds the run lock, naming it, and writes nothing', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    try {
      const exitCode = await withTryAdvisoryLock(
        database.pool,
        INDIANA_INGEST_ADVISORY_LOCK_KEY,
        () =>
          runIndianaCommand(
            { full: true },
            {
              DATABASE_URL: database.connectionString,
              OPENSTATES_API_KEY: 'fake-key-never-sent',
              LOG_LEVEL: 'silent',
            },
          ),
      );
      expect(exitCode).toBe(EXIT_CODES.failure);
      expect(String(errors.mock.calls[0]?.[0])).toContain(
        `INGEST_ALREADY_RUNNING: Another ingest run holds advisory lock ${INDIANA_INGEST_ADVISORY_LOCK_KEY}`,
      );
      expect(fetchSpy).not.toHaveBeenCalled();
      expect(await database.db.select().from(ingestRuns)).toEqual([]);
    } finally {
      fetchSpy.mockRestore();
      errors.mockRestore();
    }
  });
});
