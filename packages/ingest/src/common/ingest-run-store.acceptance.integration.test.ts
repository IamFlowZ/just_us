/**
 * M1-08 AC10 / design §3.2 (tester): the one `ingest_runs` store every command now shares. Written
 * from the interface contract: the readers' semantics (watermark: latest succeeded WITH one; full
 * pass: latest succeeded with a null `since`; run start; the menu's Last-Modified), `finish` keeping
 * the request meter's count and optionally replacing `since`, prefix versus full-scope abandonment
 * confined to one source, the dry-run store writing nothing, and the Open States request meter.
 */
import { type IngestRunCounts, ingestRuns, seedAll } from '@just-us/db';
import { asc, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { useIsolatedTestDatabase } from '../federal/testing/isolated-test-database.js';
import { contentDigests } from '../qa/testing/acceptance-world.js';
import { DRY_RUN_ID_PREFIX } from './dry-run.js';
import {
  REQUESTS_LAST_UTC_DAY_KEY,
  REQUESTS_ON_LAST_UTC_DAY_KEY,
  recordIngestRunApiRequests,
  sumApiRequestsOnUtcDay,
} from './ingest-run-requests.js';
import {
  ABANDONED_RUN_ERROR,
  createDryRunIngestRunStore,
  createIngestRunStore,
  type IngestRunStore,
} from './ingest-run-store.js';

const database = useIsolatedTestDatabase();
const T0 = Date.parse('2026-10-01T12:00:00Z');
const HOUR = 3_600_000;

/** A store whose clock is set by the test. */
function storeAt(instants: { now: number }): IngestRunStore {
  return createIngestRunStore(database.db, { now: () => instants.now });
}

/** The same, created on first use (the database exists only once the file's hooks have run). */
function lazyStore(instants: { now: number }): IngestRunStore {
  const current = (): IngestRunStore => storeAt(instants);
  return {
    lastSuccessfulWatermark: (source, scope) => current().lastSuccessfulWatermark(source, scope),
    lastSuccessfulFullPass: (source, scope) => current().lastSuccessfulFullPass(source, scope),
    lastSuccessfulRunStart: (source, scope) => current().lastSuccessfulRunStart(source, scope),
    lastSuccessfulSourceModifiedAt: (source, scope) =>
      current().lastSuccessfulSourceModifiedAt(source, scope),
    start: (input) => current().start(input),
    recordProgress: (runId, counts) => current().recordProgress(runId, counts),
    finish: (runId, result) => current().finish(runId, result),
    abandonStaleRuns: (source, match) => current().abandonStaleRuns(source, match),
  };
}

/** What the Senate and Indiana steps write beyond the base counters. */
interface ExtendedCounts extends IngestRunCounts {
  readonly failedByKind?: Readonly<Record<string, number>>;
  readonly apiRequests?: number;
}

const COUNTS: ExtendedCounts = { fetched: 3, inserted: 1, failed: 0 };

describe('the readers', () => {
  const clock = { now: T0 };
  const store = lazyStore(clock);

  beforeEach(async () => {
    await seedAll(database.db);
    clock.now = T0;
  });

  async function runOf(input: {
    readonly scope: string;
    readonly source?: 'senate_gov' | 'openstates';
    readonly at: number;
    readonly since?: Date;
    readonly status: 'succeeded' | 'failed';
    readonly watermark: Date | null;
    readonly sourceModifiedAt?: Date | null;
  }): Promise<string> {
    clock.now = input.at;
    const id = await store.start({
      source: input.source ?? 'senate_gov',
      scope: input.scope,
      since: input.since,
    });
    clock.now = input.at + 60_000;
    await store.finish(id, {
      status: input.status,
      counts: COUNTS,
      watermark: input.watermark,
      error: input.status === 'failed' ? 'boom' : null,
      sourceModifiedAt: input.sourceModifiedAt ?? null,
    });
    return id;
  }

  const SCOPE = 'senate:votes:119-2';

  it('lastSuccessfulWatermark: the latest SUCCEEDED run that has one; failed and null-watermark rows are skipped', async () => {
    expect(await store.lastSuccessfulWatermark('senate_gov', SCOPE)).toBeNull();
    const older = new Date('2026-09-20T00:00:00Z');
    const newer = new Date('2026-09-25T00:00:00Z');
    await runOf({ scope: SCOPE, at: T0, status: 'succeeded', watermark: older });
    await runOf({ scope: SCOPE, at: T0 + HOUR, status: 'succeeded', watermark: newer });
    // A later success without a watermark (a closed session with nothing new) must not erase it.
    await runOf({ scope: SCOPE, at: T0 + 2 * HOUR, status: 'succeeded', watermark: null });
    // A later failure never counts.
    await runOf({
      scope: SCOPE,
      at: T0 + 3 * HOUR,
      status: 'failed',
      watermark: new Date('2026-10-01T00:00:00Z'),
    });
    expect(await store.lastSuccessfulWatermark('senate_gov', SCOPE)).toEqual(newer);
    // Other scopes and sources are separate.
    expect(await store.lastSuccessfulWatermark('senate_gov', 'senate:votes:119-1')).toBeNull();
    expect(await store.lastSuccessfulWatermark('openstates', SCOPE)).toBeNull();
  });

  it('lastSuccessfulFullPass: the start of the latest succeeded run whose since is null', async () => {
    expect(await store.lastSuccessfulFullPass('senate_gov', SCOPE)).toBeNull();
    await runOf({ scope: SCOPE, at: T0, status: 'succeeded', watermark: null });
    await runOf({
      scope: SCOPE,
      at: T0 + HOUR,
      since: new Date('2026-09-30T00:00:00Z'),
      status: 'succeeded',
      watermark: null,
    });
    await runOf({ scope: SCOPE, at: T0 + 2 * HOUR, status: 'failed', watermark: null });
    expect(await store.lastSuccessfulFullPass('senate_gov', SCOPE)).toEqual(new Date(T0));
  });

  it('lastSuccessfulRunStart: the start of the latest succeeded run, whatever it carries', async () => {
    await runOf({ scope: SCOPE, at: T0, status: 'succeeded', watermark: null });
    await runOf({ scope: SCOPE, at: T0 + HOUR, status: 'succeeded', watermark: null });
    await runOf({ scope: SCOPE, at: T0 + 2 * HOUR, status: 'failed', watermark: null });
    expect(await store.lastSuccessfulRunStart('senate_gov', SCOPE)).toEqual(new Date(T0 + HOUR));
  });

  it('lastSuccessfulSourceModifiedAt: the latest succeeded run that stored one (a 304 stores none)', async () => {
    const trusted = new Date('2026-09-24T19:16:59Z');
    await runOf({
      scope: SCOPE,
      at: T0,
      status: 'succeeded',
      watermark: null,
      sourceModifiedAt: trusted,
    });
    await runOf({
      scope: SCOPE,
      at: T0 + HOUR,
      status: 'succeeded',
      watermark: null,
      sourceModifiedAt: null,
    });
    await runOf({
      scope: SCOPE,
      at: T0 + 2 * HOUR,
      status: 'failed',
      watermark: null,
      sourceModifiedAt: new Date('2026-10-05T00:00:00Z'),
    });
    expect(await store.lastSuccessfulSourceModifiedAt('senate_gov', SCOPE)).toEqual(trusted);
  });
});

describe('start, progress and finish', () => {
  const clock = { now: T0 };
  const store = lazyStore(clock);

  beforeEach(async () => {
    await seedAll(database.db);
    clock.now = T0;
  });

  async function rowOf(id: string) {
    const [row] = await database.db.select().from(ingestRuns).where(eq(ingestRuns.id, id));
    if (row === undefined) {
      throw new Error(`no run ${id}`);
    }
    return row;
  }

  it('opens a running row stamped by the store’s clock, with the window it was given', async () => {
    const since = new Date('2026-09-30T00:00:00Z');
    const id = await store.start({ source: 'senate_gov', scope: 'senate:votes:119-2', since });
    expect(await rowOf(id)).toMatchObject({
      status: 'running',
      startedAt: new Date(T0),
      finishedAt: null,
      since,
      watermark: null,
      sourceModifiedAt: null,
    });
    const full = await store.start({
      source: 'senate_gov',
      scope: 'senate:votes:119-1',
      since: undefined,
    });
    expect((await rowOf(full)).since).toBeNull();
  });

  it('finish records status, counts, watermark, error, the finish time and the menu’s Last-Modified', async () => {
    const id = await store.start({
      source: 'senate_gov',
      scope: 'senate:votes:119-2',
      since: undefined,
    });
    clock.now = T0 + HOUR;
    const lastModified = new Date('2026-09-24T19:16:59Z');
    const refusedCounts: ExtendedCounts = {
      fetched: 8,
      inserted: 8,
      failedByKind: { 'menu-lost-votes': 1 },
    };
    await store.finish(id, {
      status: 'succeeded',
      counts: refusedCounts,
      watermark: lastModified,
      error: null,
      sourceModifiedAt: lastModified,
    });
    expect(await rowOf(id)).toMatchObject({
      status: 'succeeded',
      finishedAt: new Date(T0 + HOUR),
      watermark: lastModified,
      sourceModifiedAt: lastModified,
      error: null,
      since: null,
      counts: { fetched: 8, inserted: 8, failedByKind: { 'menu-lost-votes': 1 } },
    });
  });

  it('finish replaces since only when told to (the refusal fallback), and an explicit null clears it', async () => {
    const window = new Date('2026-09-23T00:00:00Z');
    const kept = await store.start({
      source: 'senate_gov',
      scope: 'senate:votes:119-2',
      since: window,
    });
    await store.finish(kept, { status: 'succeeded', counts: COUNTS, watermark: null, error: null });
    expect((await rowOf(kept)).since).toEqual(window);

    const fallback = await store.start({
      source: 'senate_gov',
      scope: 'senate:votes:119-2',
      since: undefined,
    });
    await store.finish(fallback, {
      status: 'succeeded',
      counts: COUNTS,
      watermark: null,
      error: null,
      since: window,
    });
    expect((await rowOf(fallback)).since).toEqual(window);

    const cleared = await store.start({
      source: 'senate_gov',
      scope: 'senate:votes:119-2',
      since: window,
    });
    await store.finish(cleared, {
      status: 'succeeded',
      counts: COUNTS,
      watermark: null,
      error: null,
      since: null,
    });
    expect((await rowOf(cleared)).since).toBeNull();
  });

  it('keeps the request meter’s own count through progress and finish', async () => {
    const id = await store.start({
      source: 'openstates',
      scope: 'indiana:bills:2026',
      since: undefined,
    });
    await recordIngestRunApiRequests(database.db, id, {
      apiRequests: 7,
      lastUtcDay: '2026-10-04',
      onLastUtcDay: 3,
    });
    const progress: ExtendedCounts = { fetched: 50, apiRequests: 7 };
    await store.recordProgress(id, progress);
    expect((await rowOf(id)).counts).toEqual({
      fetched: 50,
      apiRequests: 7,
      [REQUESTS_LAST_UTC_DAY_KEY]: '2026-10-04',
      [REQUESTS_ON_LAST_UTC_DAY_KEY]: 3,
    });
    const finalCounts: ExtendedCounts = { fetched: 935, apiRequests: 12 };
    await store.finish(id, {
      status: 'succeeded',
      counts: finalCounts,
      watermark: null,
      error: null,
    });
    expect((await rowOf(id)).counts).toEqual({
      fetched: 935,
      apiRequests: 12,
      [REQUESTS_LAST_UTC_DAY_KEY]: '2026-10-04',
      [REQUESTS_ON_LAST_UTC_DAY_KEY]: 3,
    });
  });

  it('finish for a run that does not exist throws instead of silently doing nothing', async () => {
    await expect(
      store.finish('00000000-0000-4000-8000-000000000001', {
        status: 'succeeded',
        counts: COUNTS,
        watermark: null,
        error: null,
      }),
    ).rejects.toThrow(/not found/);
  });
});

describe('abandonStaleRuns', () => {
  const clock = { now: T0 };
  const store = lazyStore(clock);

  beforeEach(async () => {
    await seedAll(database.db);
    clock.now = T0;
  });

  async function openRun(source: 'congress_gov' | 'senate_gov' | 'openstates', scope: string) {
    clock.now += 1_000;
    return store.start({ source, scope, since: undefined });
  }

  it('closes the running rows of one source whose scope starts with the family prefix, and nothing else', async () => {
    await openRun('congress_gov', 'federal:members:119');
    await openRun('congress_gov', 'federal:bills:119');
    await openRun('congress_gov', 'federal:votes:119-2');
    await openRun('senate_gov', 'senate:votes:119-2');
    await openRun('senate_gov', 'federal:identifiers');
    await openRun('openstates', 'indiana:bills:2026');
    const finishedBefore = await openRun('congress_gov', 'federal:bills:118');
    await store.finish(finishedBefore, {
      status: 'succeeded',
      counts: COUNTS,
      watermark: null,
      error: null,
    });

    clock.now = T0 + HOUR;
    expect(await store.abandonStaleRuns('congress_gov', { scopePrefix: 'federal:' })).toBe(3);
    const rows = await database.db.select().from(ingestRuns).orderBy(asc(ingestRuns.startedAt));
    const byScope = new Map(rows.map((row) => [row.scope, row]));
    for (const scope of ['federal:members:119', 'federal:bills:119', 'federal:votes:119-2']) {
      expect(byScope.get(scope), scope).toMatchObject({
        status: 'failed',
        error: ABANDONED_RUN_ERROR,
        finishedAt: new Date(T0 + HOUR),
      });
    }
    // Another source with a matching prefix is not touched; a finished run stays finished.
    expect(byScope.get('federal:identifiers')).toMatchObject({
      status: 'running',
      source: 'senate_gov',
    });
    expect(byScope.get('senate:votes:119-2')?.status).toBe('running');
    expect(byScope.get('indiana:bills:2026')?.status).toBe('running');
    expect(byScope.get('federal:bills:118')).toMatchObject({ status: 'succeeded', error: null });
  });

  it('a full scope closes exactly that scope: senate:votes:119-1 never closes 119-2, and the prefix is exact', async () => {
    await openRun('senate_gov', 'senate:votes:119-1');
    await openRun('senate_gov', 'senate:votes:119-2');
    expect(await store.abandonStaleRuns('senate_gov', { scope: 'senate:votes:119-2' })).toBe(1);
    const rows = await database.db.select().from(ingestRuns);
    expect(Object.fromEntries(rows.map((row) => [row.scope, row.status]))).toEqual({
      'senate:votes:119-1': 'running',
      'senate:votes:119-2': 'failed',
    });
    expect(await store.abandonStaleRuns('senate_gov', { scope: 'senate:votes:119-2' })).toBe(0);
    // M1-09 R2: an exact match never matches a part of a scope, and `%` and `_` are not wildcards.
    expect(await store.abandonStaleRuns('senate_gov', { scope: 'votes:119-1' })).toBe(0);
    expect(await store.abandonStaleRuns('senate_gov', { scope: '%' })).toBe(0);
    expect(await store.abandonStaleRuns('senate_gov', { scope: 'senate:votes:119-_' })).toBe(0);
    expect(await store.abandonStaleRuns('senate_gov', { scopePrefix: 'votes:' })).toBe(0);
    expect(await store.abandonStaleRuns('senate_gov', { scopePrefix: '%:' })).toBe(0);
  });
});

describe('the dry-run store', () => {
  beforeEach(async () => {
    await seedAll(database.db);
  });

  it('reads like the real store, answers ids dry-run:{scope}, and writes nothing', async () => {
    const real = storeAt({ now: T0 });
    const id = await real.start({
      source: 'senate_gov',
      scope: 'senate:votes:119-2',
      since: undefined,
    });
    await real.finish(id, {
      status: 'succeeded',
      counts: COUNTS,
      watermark: new Date('2026-09-24T19:16:59Z'),
      error: null,
      sourceModifiedAt: new Date('2026-09-24T19:16:59Z'),
    });
    const before = await contentDigests(database.db);

    const dry = createDryRunIngestRunStore(database.db);
    expect(await dry.lastSuccessfulWatermark('senate_gov', 'senate:votes:119-2')).toEqual(
      new Date('2026-09-24T19:16:59Z'),
    );
    expect(await dry.lastSuccessfulFullPass('senate_gov', 'senate:votes:119-2')).toEqual(
      new Date(T0),
    );
    const dryId = await dry.start({
      source: 'senate_gov',
      scope: 'senate:votes:119-2',
      since: undefined,
    });
    expect(dryId).toBe(`${DRY_RUN_ID_PREFIX}senate:votes:119-2`);
    await dry.recordProgress(dryId, COUNTS);
    await dry.finish(dryId, { status: 'failed', counts: COUNTS, watermark: null, error: 'x' });
    expect(await dry.abandonStaleRuns('senate_gov', { scopePrefix: 'senate:' })).toBe(0);
    expect(await contentDigests(database.db)).toEqual(before);
  });
});

describe('the Open States request meter', () => {
  const clock = { now: T0 };
  const store = lazyStore(clock);

  beforeEach(async () => {
    await seedAll(database.db);
  });

  it('sums the requests counted on a UTC day, whatever the status, including a run started the day before', async () => {
    const day = '2026-10-02';
    const spend = async (
      startedAt: string,
      requests: number,
      lastUtcDay: string,
      onLastUtcDay = requests,
    ): Promise<void> => {
      clock.now = Date.parse(startedAt);
      const id = await store.start({
        source: 'openstates',
        scope: 'indiana:bills:2026',
        since: undefined,
      });
      await recordIngestRunApiRequests(database.db, id, {
        apiRequests: requests,
        lastUtcDay,
        onLastUtcDay,
      });
    };
    await spend('2026-10-01T20:00:00Z', 60, day, 12); // started yesterday, 12 of its 60 today
    await spend('2026-10-02T00:30:00Z', 40, day); // today, left running (a killed run spent its requests)
    clock.now = Date.parse('2026-10-02T01:00:00Z');
    const failed = await store.start({
      source: 'openstates',
      scope: 'indiana:people',
      since: undefined,
    });
    await recordIngestRunApiRequests(database.db, failed, {
      apiRequests: 5,
      lastUtcDay: day,
      onLastUtcDay: 5,
    });
    const spent: ExtendedCounts = { apiRequests: 5 };
    await store.finish(failed, {
      status: 'failed',
      counts: spent,
      watermark: null,
      error: 'quota',
    });
    await spend('2026-09-30T10:00:00Z', 999, '2026-09-30'); // two days ago: not in today's budget
    // Another source's requests are not Open States'.
    clock.now = Date.parse('2026-10-02T02:00:00Z');
    const other = await store.start({
      source: 'congress_gov',
      scope: 'federal:bills:119',
      since: undefined,
    });
    await recordIngestRunApiRequests(database.db, other, {
      apiRequests: 500,
      lastUtcDay: day,
      onLastUtcDay: 500,
    });

    expect(await sumApiRequestsOnUtcDay(database.db, 'openstates', day)).toBe(12 + 40 + 5);
    expect(await sumApiRequestsOnUtcDay(database.db, 'congress_gov', day)).toBe(500);
    expect(await sumApiRequestsOnUtcDay(database.db, 'senate_gov', day)).toBe(0);
  });
});
