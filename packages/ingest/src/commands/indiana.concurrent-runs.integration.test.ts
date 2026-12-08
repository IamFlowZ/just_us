/**
 * M1-13 §11 (R1), tester: two `ingest indiana` invocations at once. The first holds the run lock while
 * its first Open States request is parked on a stubbed fetch (nothing leaves the machine); the second
 * must exit 1 naming the lock, send no request and write no ingest_runs row. After the first ends,
 * the lock is free again.
 */
import { ingestRuns } from '@just-us/db';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useIsolatedTestDatabase } from '../federal/testing/isolated-test-database.js';
import { EXIT_CODES } from '../indiana/constants.js';
import { runIndianaCommand } from './indiana.js';

const database = useIsolatedTestDatabase();

afterEach(() => {
  vi.restoreAllMocks();
});

describe('two concurrent ingest indiana runs', () => {
  it('the second exits 1 with the lock error, sends nothing, writes no row; the lock frees afterwards', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    let release: () => void = () => undefined;
    const parked = new Promise<void>((resolve) => {
      release = resolve;
    });
    let calls = 0;
    const fetchStub = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      calls += 1;
      await parked;
      return new Response('{}', { status: 404 });
    });
    const environment = {
      DATABASE_URL: database.connectionString,
      OPENSTATES_API_KEY: 'fake-key-never-sent-anywhere',
      LOG_LEVEL: 'silent',
    };

    const first = runIndianaCommand({ full: true }, environment);
    // Wait until the first run is inside the lock (its first request is parked).
    for (let waited = 0; waited < 200 && calls === 0; waited += 1) {
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    expect(calls).toBe(1);
    const rowsBefore = (await database.db.select().from(ingestRuns)).length;
    errors.mockClear();

    const second = await runIndianaCommand({ full: true }, environment);
    expect(second).toBe(EXIT_CODES.failure);
    expect(String(errors.mock.calls[0]?.[0])).toContain('INGEST_ALREADY_RUNNING');
    expect(calls).toBe(1);
    expect(fetchStub).toHaveBeenCalledTimes(1);
    expect((await database.db.select().from(ingestRuns)).length).toBe(rowsBefore);
    // The error output never carries the API key.
    expect(errors.mock.calls.flat().join('\n')).not.toContain('fake-key-never-sent-anywhere');

    release();
    expect(await first).toBe(EXIT_CODES.failure);

    // Lock released on the failure path: a third invocation gets past the lock (reaches fetch again).
    const before = calls;
    errors.mockClear();
    await runIndianaCommand({ full: true }, environment);
    expect(calls).toBeGreaterThan(before);
    expect(errors.mock.calls.flat().join('\n')).not.toContain('INGEST_ALREADY_RUNNING');
  });
});
