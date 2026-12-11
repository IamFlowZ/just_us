/**
 * The consolidated `ingest_runs` store (M1-08 §3.2), with the cases of the three copies it replaced:
 * M1-04's federal store, M1-05's Senate store and M1-06's Indiana run log.
 */
import { type IngestRunCounts, ingestRuns } from '@just-us/db';
import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { createManualClock } from '../federal/senate/testing/test-http.js';
import { useIsolatedTestDatabase } from '../federal/testing/isolated-test-database.js';
import { DRY_RUN_ID_PREFIX } from './dry-run.js';
import { recordIngestRunApiRequests, sumApiRequestsOnUtcDay } from './ingest-run-requests.js';
import {
  ABANDONED_RUN_ERROR,
  createDryRunIngestRunStore,
  createIngestRunStore,
} from './ingest-run-store.js';

const database = useIsolatedTestDatabase();
const SENATE_SCOPE = 'senate:votes:119-2';
const TODAY = new Date('2026-09-27T00:00:00.000Z');

/** Indiana counts carry `apiRequests`, which the base IngestRunCounts interface does not declare. */
function countsWith(extra: Readonly<Record<string, unknown>>): IngestRunCounts {
  return extra as IngestRunCounts;
}

async function rowOf(id: string): Promise<typeof ingestRuns.$inferSelect | undefined> {
  const [row] = await database.db.select().from(ingestRuns).where(eq(ingestRuns.id, id));
  return row;
}

describe('start and finish', () => {
  it('stamps start and finish with the injected clock, and stores counts, watermark and error', async () => {
    const clock = createManualClock(new Date('2026-09-27T12:00:00Z'));
    const runs = createIngestRunStore(database.db, clock);
    const id = await runs.start({
      source: 'congress_gov',
      scope: 'federal:bills:119',
      since: new Date('2026-09-24T00:00:00Z'),
    });
    expect(await rowOf(id)).toMatchObject({
      status: 'running',
      since: new Date('2026-09-24T00:00:00Z'),
      startedAt: new Date('2026-09-27T12:00:00Z'),
      sourceModifiedAt: null,
    });
    clock.advanceBy(5_000);
    const counts = { fetched: 3, inserted: 1, updated: 1, unchanged: 1, removed: 2, failed: 0 };
    await runs.finish(id, {
      status: 'succeeded',
      counts,
      watermark: new Date('2026-09-26T00:00:00Z'),
      error: null,
    });
    expect(await rowOf(id)).toMatchObject({
      status: 'succeeded',
      counts,
      watermark: new Date('2026-09-26T00:00:00Z'),
      finishedAt: new Date('2026-09-27T12:00:05Z'),
      error: null,
      // Omitted on finish: the window is unchanged and no source instant was seen.
      since: new Date('2026-09-24T00:00:00Z'),
      sourceModifiedAt: null,
    });
  });

  it('finish records the window actually used and the source-modified instant (P5, S1)', async () => {
    const runs = createIngestRunStore(database.db, createManualClock(TODAY));
    const id = await runs.start({ source: 'senate_gov', scope: SENATE_SCOPE, since: undefined });
    await runs.finish(id, {
      status: 'succeeded',
      counts: {},
      watermark: new Date('2026-09-24T19:16:59Z'),
      error: null,
      since: new Date('2026-09-23T19:16:59Z'),
      sourceModifiedAt: new Date('2026-09-24T19:16:59Z'),
    });
    expect(await rowOf(id)).toMatchObject({
      since: new Date('2026-09-23T19:16:59Z'),
      sourceModifiedAt: new Date('2026-09-24T19:16:59Z'),
    });
    // An explicit null clears the window (never used today, but the contract allows it).
    const second = await runs.start({ source: 'senate_gov', scope: SENATE_SCOPE, since: TODAY });
    await runs.finish(second, {
      status: 'succeeded',
      counts: {},
      watermark: null,
      error: null,
      since: null,
    });
    expect(await rowOf(second)).toMatchObject({ since: null, sourceModifiedAt: null });
  });

  it('finish throws when the row is missing', async () => {
    const runs = createIngestRunStore(database.db, createManualClock(TODAY));
    await expect(
      runs.finish('00000000-0000-0000-0000-000000000000', {
        status: 'failed',
        counts: {},
        watermark: null,
        error: 'x',
      }),
    ).rejects.toThrow(/not found/);
  });
});

describe('the latest-successful readers', () => {
  it('read the watermark, the full pass, the run start and the source-modified instant per (source, scope)', async () => {
    const at = (iso: string): Date => new Date(iso);
    await database.db.insert(ingestRuns).values([
      {
        source: 'senate_gov',
        scope: SENATE_SCOPE,
        status: 'succeeded',
        startedAt: at('2026-09-20T00:00:00Z'),
        since: null,
        watermark: at('2026-09-20T00:00:00Z'),
        sourceModifiedAt: at('2026-09-19T12:00:00Z'),
      },
      {
        // Incremental; its menu was a 304, so no source instant.
        source: 'senate_gov',
        scope: SENATE_SCOPE,
        status: 'succeeded',
        startedAt: at('2026-09-21T00:00:00Z'),
        since: at('2026-09-19T00:00:00Z'),
        watermark: at('2026-09-21T00:00:00Z'),
        sourceModifiedAt: null,
      },
      {
        // Succeeded without a watermark (a crosswalk-like row): skipped by the watermark reader.
        source: 'senate_gov',
        scope: SENATE_SCOPE,
        status: 'succeeded',
        startedAt: at('2026-09-22T00:00:00Z'),
        since: at('2026-09-20T00:00:00Z'),
        watermark: null,
      },
      {
        source: 'senate_gov',
        scope: SENATE_SCOPE,
        status: 'failed',
        startedAt: at('2026-09-23T00:00:00Z'),
        since: null,
        watermark: at('2026-09-23T00:00:00Z'),
        sourceModifiedAt: at('2026-09-23T00:00:00Z'),
      },
      {
        source: 'senate_gov',
        scope: SENATE_SCOPE,
        status: 'running',
        startedAt: at('2026-09-24T00:00:00Z'),
      },
      {
        source: 'congress_gov',
        scope: SENATE_SCOPE,
        status: 'succeeded',
        startedAt: at('2026-09-25T00:00:00Z'),
        watermark: at('2026-09-25T00:00:00Z'),
        sourceModifiedAt: at('2026-09-25T00:00:00Z'),
      },
    ]);
    const runs = createIngestRunStore(database.db, createManualClock(TODAY));
    expect(await runs.lastSuccessfulWatermark('senate_gov', SENATE_SCOPE)).toEqual(
      at('2026-09-21T00:00:00Z'),
    );
    expect(await runs.lastSuccessfulFullPass('senate_gov', SENATE_SCOPE)).toEqual(
      at('2026-09-20T00:00:00Z'),
    );
    expect(await runs.lastSuccessfulRunStart('senate_gov', SENATE_SCOPE)).toEqual(
      at('2026-09-22T00:00:00Z'),
    );
    expect(await runs.lastSuccessfulSourceModifiedAt('senate_gov', SENATE_SCOPE)).toEqual(
      at('2026-09-19T12:00:00Z'),
    );
    for (const read of [
      runs.lastSuccessfulWatermark,
      runs.lastSuccessfulFullPass,
      runs.lastSuccessfulRunStart,
      runs.lastSuccessfulSourceModifiedAt,
    ]) {
      expect(await read('senate_gov', 'senate:votes:119-1')).toBeNull();
    }
  });
});

describe('abandonStaleRuns', () => {
  it('closes running rows of one source under a prefix only; other sources stay untouched', async () => {
    await database.db.insert(ingestRuns).values([
      { source: 'congress_gov', scope: 'federal:votes:119-2', status: 'running' },
      { source: 'congress_gov', scope: 'federal:bills:119', status: 'running' },
      { source: 'congress_gov', scope: 'indiana:bills:2026', status: 'running' },
      { source: 'senate_gov', scope: 'federal:identifiers', status: 'running' },
    ]);
    const runs = createIngestRunStore(database.db, createManualClock(TODAY));
    expect(await runs.abandonStaleRuns('congress_gov', { scopePrefix: 'federal:' })).toBe(2);
    const rows = await database.db.select().from(ingestRuns);
    expect(
      rows
        .filter((row) => row.status === 'failed')
        .map((row) => [row.source, row.scope, row.error, row.finishedAt])
        .toSorted(),
    ).toEqual([
      ['congress_gov', 'federal:bills:119', ABANDONED_RUN_ERROR, TODAY],
      ['congress_gov', 'federal:votes:119-2', ABANDONED_RUN_ERROR, TODAY],
    ]);
  });

  it('closes exactly one scope when passed { scope }', async () => {
    await database.db.insert(ingestRuns).values([
      { source: 'senate_gov', scope: SENATE_SCOPE, status: 'running' },
      { source: 'senate_gov', scope: 'senate:votes:119-1', status: 'running' },
    ]);
    const runs = createIngestRunStore(database.db, createManualClock(TODAY));
    expect(await runs.abandonStaleRuns('senate_gov', { scope: SENATE_SCOPE })).toBe(1);
    const rows = await database.db.select().from(ingestRuns);
    expect(rows.find((row) => row.scope === SENATE_SCOPE)).toMatchObject({
      status: 'failed',
      error: ABANDONED_RUN_ERROR,
    });
    expect(rows.find((row) => row.scope === 'senate:votes:119-1')?.status).toBe('running');
  });

  it('M1-09 R2: an exact scope closes only itself; a family prefix closes both Indiana sessions', async () => {
    await database.db.insert(ingestRuns).values([
      { source: 'openstates', scope: 'indiana:bills:2018', status: 'running' },
      { source: 'openstates', scope: 'indiana:bills:2018ss1', status: 'running' },
      { source: 'openstates', scope: 'indiana:people', status: 'running' },
    ]);
    const runs = createIngestRunStore(database.db, createManualClock(TODAY));
    expect(await runs.abandonStaleRuns('openstates', { scope: 'indiana:bills:2018' })).toBe(1);
    const statuses = async () =>
      Object.fromEntries(
        (await database.db.select().from(ingestRuns)).map((row) => [row.scope, row.status]),
      );
    expect(await statuses()).toEqual({
      'indiana:bills:2018': 'failed',
      'indiana:bills:2018ss1': 'running',
      'indiana:people': 'running',
    });
    expect(await runs.abandonStaleRuns('openstates', { scopePrefix: 'indiana:' })).toBe(2);
    expect(await statuses()).toEqual({
      'indiana:bills:2018': 'failed',
      'indiana:bills:2018ss1': 'failed',
      'indiana:people': 'failed',
    });
  });

  it('M1-09 R2: rejects a prefix without its trailing colon, and an empty match, before any write', async () => {
    await database.db
      .insert(ingestRuns)
      .values({ source: 'openstates', scope: 'indiana:bills:2018', status: 'running' });
    const runs = createIngestRunStore(database.db, createManualClock(TODAY));
    const cast = (prefix: string) => ({ scopePrefix: prefix }) as { scopePrefix: `${string}:` };
    await expect(runs.abandonStaleRuns('openstates', cast('indiana:bills:2018'))).rejects.toThrow(
      RangeError,
    );
    await expect(runs.abandonStaleRuns('openstates', cast(''))).rejects.toThrow(RangeError);
    await expect(runs.abandonStaleRuns('openstates', { scopePrefix: ':' })).rejects.toThrow(
      RangeError,
    );
    await expect(runs.abandonStaleRuns('openstates', { scope: '' })).rejects.toThrow(RangeError);
    const [row] = await database.db.select().from(ingestRuns);
    expect(row?.status).toBe('running');
  });
});

describe('the dry-run store', () => {
  it('reads like the database store and writes nothing; ids are dry-run:{scope}', async () => {
    const clock = createManualClock(TODAY);
    const live = createIngestRunStore(database.db, clock);
    const id = await live.start({ source: 'senate_gov', scope: SENATE_SCOPE, since: undefined });
    await live.finish(id, {
      status: 'succeeded',
      counts: {},
      watermark: new Date('2026-09-24T00:00:00Z'),
      error: null,
      sourceModifiedAt: new Date('2026-09-24T00:00:00Z'),
    });
    await database.db
      .insert(ingestRuns)
      .values({ source: 'senate_gov', scope: 'senate:votes:119-1', status: 'running' });
    const before = await database.db.select().from(ingestRuns);

    const dryRun = createDryRunIngestRunStore(database.db);
    expect(await dryRun.lastSuccessfulWatermark('senate_gov', SENATE_SCOPE)).toEqual(
      new Date('2026-09-24T00:00:00Z'),
    );
    expect(await dryRun.lastSuccessfulSourceModifiedAt('senate_gov', SENATE_SCOPE)).toEqual(
      new Date('2026-09-24T00:00:00Z'),
    );
    const dryId = await dryRun.start({
      source: 'senate_gov',
      scope: SENATE_SCOPE,
      since: undefined,
    });
    expect(dryId).toBe(`${DRY_RUN_ID_PREFIX}${SENATE_SCOPE}`);
    await dryRun.recordProgress(dryId, { fetched: 1 });
    await dryRun.finish(dryId, { status: 'failed', counts: {}, watermark: null, error: 'x' });
    expect(await dryRun.abandonStaleRuns('senate_gov', { scopePrefix: 'senate:' })).toBe(0);
    expect(await database.db.select().from(ingestRuns)).toEqual(before);
  });
});

describe('progress and request metering (M1-06 semantics, moved to common)', () => {
  it('progress replaces the counts; the budget hook merges its keys without clobbering them', async () => {
    const runs = createIngestRunStore(database.db, createManualClock(TODAY));
    const id = await runs.start({
      source: 'openstates',
      scope: 'indiana:bills:2026',
      since: undefined,
    });
    await runs.recordProgress(id, { fetched: 20, inserted: 3 });
    await recordIngestRunApiRequests(database.db, id, {
      apiRequests: 2,
      lastUtcDay: '2026-09-27',
      onLastUtcDay: 2,
    });
    await recordIngestRunApiRequests(database.db, id, {
      apiRequests: 3,
      lastUtcDay: '2026-09-27',
      onLastUtcDay: 3,
    });
    expect((await rowOf(id))?.counts).toEqual({
      fetched: 20,
      inserted: 3,
      apiRequests: 3,
      apiRequestsLastUtcDay: '2026-09-27',
      apiRequestsOnLastUtcDay: 3,
    });
    await runs.recordProgress(id, { fetched: 40 });
    await runs.finish(id, {
      status: 'succeeded',
      counts: { fetched: 41 },
      watermark: null,
      error: null,
    });
    // Progress and finish replace the counts but keep every meter-only key (M1-12).
    expect((await rowOf(id))?.counts).toEqual({
      fetched: 41,
      apiRequestsLastUtcDay: '2026-09-27',
      apiRequestsOnLastUtcDay: 3,
    });
  });

  it('counts a run on each UTC day by its persisted last day; legacy rows by their own rule (M1-12 AC9)', async () => {
    const at = (iso: string): Date => new Date(iso);
    const day = '2026-10-05';
    await database.db.insert(ingestRuns).values([
      // (a) a step started on 10-03 that crossed two midnights: 3 of its requests on 10-05.
      {
        source: 'openstates',
        scope: 'indiana:bills:2026',
        status: 'succeeded',
        startedAt: at('2026-10-03T23:00:00Z'),
        counts: countsWith({
          apiRequests: 18,
          apiRequestsLastUtcDay: '2026-10-05',
          apiRequestsOnLastUtcDay: 3,
        }),
      },
      // (b) its last request on 10-04: nothing on 10-05.
      {
        source: 'openstates',
        scope: 'indiana:people',
        status: 'succeeded',
        startedAt: at('2026-10-04T10:00:00Z'),
        counts: countsWith({
          apiRequests: 9,
          apiRequestsLastUtcDay: '2026-10-04',
          apiRequestsOnLastUtcDay: 9,
        }),
      },
      // (c) a legacy row started on 10-05.
      {
        source: 'openstates',
        scope: 'indiana:sessions',
        status: 'failed',
        startedAt: at('2026-10-05T01:00:00Z'),
        counts: countsWith({ apiRequests: 7 }),
      },
      // (d) a legacy row started on 10-04 that crossed into 10-05.
      {
        source: 'openstates',
        scope: 'indiana:bills:2026',
        status: 'succeeded',
        startedAt: at('2026-10-04T23:00:00Z'),
        counts: countsWith({ apiRequests: 30, apiRequestsAfterStartDay: 4 }),
      },
      // (e) started eight days earlier: beyond the lookback, not read.
      {
        source: 'openstates',
        scope: 'indiana:bills:2026',
        status: 'running',
        startedAt: at('2026-09-27T00:00:00Z'),
        counts: countsWith({
          apiRequests: 500,
          apiRequestsLastUtcDay: '2026-10-05',
          apiRequestsOnLastUtcDay: 500,
        }),
      },
      // (f) malformed: 0.
      {
        source: 'openstates',
        scope: 'indiana:sessions',
        status: 'succeeded',
        startedAt: at('2026-10-05T02:00:00Z'),
        counts: countsWith({ apiRequestsLastUtcDay: 'yesterday', apiRequestsOnLastUtcDay: 'x' }),
      },
    ]);
    expect(await sumApiRequestsOnUtcDay(database.db, 'openstates', day)).toBe(3 + 7 + 4);
    expect(await sumApiRequestsOnUtcDay(database.db, 'openstates', '2026-10-04')).toBe(9 + 30);
  });

  it("sums today's requests over succeeded, failed and running rows of the source only; a malformed count is 0", async () => {
    const at = (iso: string): Date => new Date(iso);
    await database.db.insert(ingestRuns).values([
      {
        source: 'openstates',
        scope: 'indiana:sessions',
        status: 'succeeded',
        startedAt: at('2026-09-27T01:00:00Z'),
        counts: countsWith({ apiRequests: 1 }),
      },
      {
        source: 'openstates',
        scope: 'indiana:people',
        status: 'failed',
        startedAt: at('2026-09-27T02:00:00Z'),
        counts: countsWith({ apiRequests: 4 }),
      },
      {
        source: 'openstates',
        scope: 'indiana:bills:2026',
        status: 'running',
        startedAt: at('2026-09-27T03:00:00Z'),
        counts: countsWith({ apiRequests: 10 }),
      },
      {
        source: 'openstates',
        scope: 'indiana:bills:2026',
        status: 'succeeded',
        startedAt: at('2026-09-26T23:00:00Z'),
        counts: countsWith({ apiRequests: 999 }),
      },
      {
        source: 'openstates',
        scope: 'indiana:sessions',
        status: 'succeeded',
        startedAt: at('2026-09-27T04:00:00Z'),
        counts: countsWith({ apiRequests: 'not-a-number' }),
      },
      {
        source: 'congress_gov',
        scope: 'federal:members:119',
        status: 'succeeded',
        startedAt: at('2026-09-27T01:00:00Z'),
        counts: countsWith({ apiRequests: 500 }),
      },
    ]);
    expect(await sumApiRequestsOnUtcDay(database.db, 'openstates', '2026-09-27')).toBe(1 + 4 + 10);
  });
});
