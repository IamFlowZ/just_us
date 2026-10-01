import { ingestRuns } from '@just-us/db';
import { useTestDatabase } from '@just-us/db/testing';
import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import {
  findLastSuccessfulRunStart,
  findLastSuccessfulWatermark,
  finishIngestRun,
  recordIngestRunApiRequests,
  recordIngestRunProgress,
  startIngestRun,
  sumApiRequestsSince,
} from './ingest-run-log.js';

const TODAY = new Date('2026-09-27T00:00:00.000Z');

describe('ingest run log', () => {
  const database = useTestDatabase();

  async function run(
    scope: string,
    startedAt: string,
    status: 'running' | 'succeeded' | 'failed',
    apiRequests: number,
    watermark: string | null = null,
    source: 'openstates' | 'congress_gov' = 'openstates',
  ) {
    const id = await startIngestRun(database.db, {
      source,
      scope,
      since: null,
      startedAt: new Date(startedAt),
    });
    await recordIngestRunApiRequests(database.db, id, apiRequests);
    if (status !== 'running') {
      await finishIngestRun(database.db, id, {
        status,
        finishedAt: new Date(startedAt),
        counts: { fetched: 1, apiRequests } as { fetched: number },
        watermark: watermark === null ? null : new Date(watermark),
        error: null,
      });
    }
    return id;
  }

  it("sums today's Open States requests over succeeded, failed and still-running runs, not yesterday's or other sources'", async () => {
    await run('indiana:sessions', '2026-09-27T01:00:00Z', 'succeeded', 1);
    await run('indiana:people', '2026-09-27T01:01:00Z', 'failed', 4);
    await run('indiana:bills:2026', '2026-09-27T01:02:00Z', 'running', 17);
    await run('indiana:bills:2026', '2026-09-26T23:59:59Z', 'succeeded', 50);
    await run('federal:members:119', '2026-09-27T02:00:00Z', 'succeeded', 9, null, 'congress_gov');
    expect(await sumApiRequestsSince(database.db, 'openstates', TODAY)).toBe(22);

    // The budget hook's write keeps the other counts; progress replaces them.
    const id = await startIngestRun(database.db, {
      source: 'openstates',
      scope: 'indiana:bills:2026',
      since: null,
      startedAt: TODAY,
    });
    await recordIngestRunProgress(database.db, id, { fetched: 20, inserted: 3 });
    await recordIngestRunApiRequests(database.db, id, 2);
    const [row] = await database.db.select().from(ingestRuns).where(eq(ingestRuns.id, id));
    expect(row?.counts).toEqual({ fetched: 20, inserted: 3, apiRequests: 2 });
  });

  it('recordIngestRunApiRequests keeps the other counts; progress replaces them', async () => {
    const id = await startIngestRun(database.db, {
      source: 'openstates',
      scope: 'indiana:bills:2026',
      since: null,
      startedAt: TODAY,
    });
    await recordIngestRunProgress(database.db, id, { fetched: 20, inserted: 3 });
    await recordIngestRunApiRequests(database.db, id, 2);
    const [row] = await database.db.select().from(ingestRuns).where(eq(ingestRuns.id, id));
    expect(row?.counts).toEqual({ fetched: 20, inserted: 3, apiRequests: 2 });
  });

  it("a run that crossed midnight: its requests after its start day count toward the next day's budget, and progress and finish writes keep that count", async () => {
    const id = await startIngestRun(database.db, {
      source: 'openstates',
      scope: 'indiana:bills:2026',
      since: null,
      startedAt: new Date('2026-09-26T23:50:00Z'),
    });
    await recordIngestRunApiRequests(database.db, id, 30);
    await recordIngestRunApiRequests(database.db, id, 45, 15);
    await recordIngestRunProgress(database.db, id, { fetched: 60 });
    await finishIngestRun(database.db, id, {
      status: 'succeeded',
      finishedAt: new Date('2026-09-27T00:20:00Z'),
      counts: { fetched: 80 },
      watermark: null,
      error: null,
    });
    const [row] = await database.db.select().from(ingestRuns).where(eq(ingestRuns.id, id));
    expect(row?.counts).toEqual({ fetched: 80, apiRequestsAfterStartDay: 15 });

    await run('indiana:sessions', '2026-09-27T01:00:00Z', 'succeeded', 2);
    // Two days back is out of reach: a run is not expected to cross two midnights.
    await run('indiana:bills:2026', '2026-09-25T23:00:00Z', 'succeeded', 40);
    expect(await sumApiRequestsSince(database.db, 'openstates', TODAY)).toBe(15 + 2);
  });

  it('finds the watermark and start of the most recently started successful run', async () => {
    await run('indiana:bills:2026', '2026-09-20T10:00:00Z', 'succeeded', 1, '2026-09-19T00:00:00Z');
    await run('indiana:bills:2026', '2026-09-21T10:00:00Z', 'succeeded', 1, '2026-09-21T00:00:00Z');
    await run('indiana:bills:2026', '2026-09-22T10:00:00Z', 'failed', 1, null);
    await run('indiana:bills:2026', '2026-09-23T10:00:00Z', 'succeeded', 1, null);
    await run('indiana:bills:2025', '2026-09-24T10:00:00Z', 'succeeded', 1, '2026-09-24T00:00:00Z');
    expect(await findLastSuccessfulWatermark(database.db, 'indiana:bills:2026')).toEqual(
      new Date('2026-09-21T00:00:00Z'),
    );
    expect(await findLastSuccessfulRunStart(database.db, 'indiana:bills:2026')).toEqual(
      new Date('2026-09-23T10:00:00Z'),
    );
    expect(await findLastSuccessfulWatermark(database.db, 'indiana:people')).toBeNull();
  });
});
