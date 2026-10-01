import { ingestRuns } from '@just-us/db';
import { useTestDatabase } from '@just-us/db/testing';
import { describe, expect, it } from 'vitest';
import { createManualClock } from '../testing/test-http.js';
import {
  ABANDONED_RUN_ERROR,
  createDryRunIngestRunStore,
  createIngestRunStore,
  DRY_RUN_ID,
} from './ingest-run-store.js';

const SCOPE = 'senate:votes:119-2';
const COUNTS = { fetched: 1, inserted: 1 };

describe('IngestRunStore', () => {
  const testDatabase = useTestDatabase();

  it('stamps start and finish with the injected clock', async () => {
    const clock = createManualClock(new Date('2026-09-27T12:00:00Z'));
    const runs = createIngestRunStore(testDatabase.db, clock);
    const id = await runs.start({ source: 'senate_gov', scope: SCOPE, since: undefined });
    clock.advanceBy(5_000);
    const watermark = new Date('2026-09-24T19:16:59Z');
    await runs.finish(id, { status: 'succeeded', counts: COUNTS, watermark, error: null });
    const [row] = await testDatabase.db.select().from(ingestRuns);
    expect(row).toMatchObject({
      id,
      source: 'senate_gov',
      scope: SCOPE,
      since: null,
      startedAt: new Date('2026-09-27T12:00:00Z'),
      finishedAt: new Date('2026-09-27T12:00:05Z'),
      status: 'succeeded',
      counts: COUNTS,
      watermark,
      error: null,
    });
  });

  it('finds the latest succeeded watermark and the latest succeeded full pass', async () => {
    const clock = createManualClock(new Date('2026-09-01T00:00:00Z'));
    const runs = createIngestRunStore(testDatabase.db, clock);
    const record = async (input: {
      readonly since: Date | undefined;
      readonly status: 'succeeded' | 'failed' | 'running';
      readonly watermark: Date;
    }): Promise<Date> => {
      clock.advanceBy(86_400_000);
      const startedAt = new Date(clock.now());
      const id = await runs.start({ source: 'senate_gov', scope: SCOPE, since: input.since });
      if (input.status !== 'running') {
        await runs.finish(id, {
          status: input.status,
          counts: {},
          watermark: input.watermark,
          error: null,
        });
      }
      return startedAt;
    };
    const fullPass = await record({
      since: undefined,
      status: 'succeeded',
      watermark: new Date('2026-09-02T00:00:00Z'),
    });
    await record({
      since: new Date('2026-09-01T00:00:00Z'),
      status: 'succeeded',
      watermark: new Date('2026-09-03T00:00:00Z'),
    });
    await record({
      since: undefined,
      status: 'failed',
      watermark: new Date('2026-09-09T00:00:00Z'),
    });
    await record({
      since: undefined,
      status: 'running',
      watermark: new Date('2026-09-09T00:00:00Z'),
    });
    await runs.start({ source: 'congress_gov', scope: SCOPE, since: undefined });

    expect(await runs.lastSuccessfulWatermark('senate_gov', SCOPE)).toEqual(
      new Date('2026-09-03T00:00:00Z'),
    );
    expect(await runs.lastSuccessfulFullPass('senate_gov', SCOPE)).toEqual(fullPass);
    expect(await runs.lastSuccessfulWatermark('senate_gov', 'senate:votes:119-1')).toBeNull();
    expect(await runs.lastSuccessfulFullPass('senate_gov', 'senate:votes:119-1')).toBeNull();
  });

  it('closes stale running rows of one scope as abandoned', async () => {
    const runs = createIngestRunStore(
      testDatabase.db,
      createManualClock(new Date('2026-09-27T12:00:00Z')),
    );
    await runs.start({ source: 'senate_gov', scope: SCOPE, since: undefined });
    await runs.start({ source: 'senate_gov', scope: 'senate:votes:119-1', since: undefined });
    expect(await runs.abandonStaleRuns('senate_gov', SCOPE)).toBe(1);
    const rows = await testDatabase.db.select().from(ingestRuns);
    expect(rows.find((row) => row.scope === SCOPE)).toMatchObject({
      status: 'failed',
      error: ABANDONED_RUN_ERROR,
    });
    expect(rows.find((row) => row.scope === 'senate:votes:119-1')?.status).toBe('running');
  });

  it('dry run: reads like the database store and writes nothing', async () => {
    const clock = createManualClock(new Date('2026-09-27T12:00:00Z'));
    const database = createIngestRunStore(testDatabase.db, clock);
    const id = await database.start({ source: 'senate_gov', scope: SCOPE, since: undefined });
    await database.finish(id, {
      status: 'succeeded',
      counts: {},
      watermark: new Date('2026-09-24T00:00:00Z'),
      error: null,
    });
    const before = await testDatabase.db.select().from(ingestRuns);

    const dryRun = createDryRunIngestRunStore(testDatabase.db);
    expect(await dryRun.lastSuccessfulWatermark('senate_gov', SCOPE)).toEqual(
      new Date('2026-09-24T00:00:00Z'),
    );
    const dryId = await dryRun.start({ source: 'senate_gov', scope: SCOPE, since: undefined });
    expect(dryId).toBe(DRY_RUN_ID);
    await dryRun.finish(dryId, { status: 'failed', counts: {}, watermark: null, error: 'x' });
    expect(await dryRun.abandonStaleRuns('senate_gov', SCOPE)).toBe(0);
    expect(await testDatabase.db.select().from(ingestRuns)).toEqual(before);
  });
});
