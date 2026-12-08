import { ingestRuns } from '@just-us/db';
import {
  createDailyBudgetTracker,
  createLogger,
  HttpDailyBudgetExhaustedError,
  systemClock,
} from '@just-us/shared';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useIsolatedTestDatabase } from '../federal/testing/isolated-test-database.js';
import { createRequestMeter } from '../indiana/command/request-meter.js';
import {
  METER_ONLY_COUNT_KEYS,
  recordIngestRunApiRequests,
  sumApiRequestsOnUtcDay,
} from './ingest-run-requests.js';
import { createIngestRunStore } from './ingest-run-store.js';

/**
 * M1-12 AC7/AC9 against a real database: an Open States step that crosses two UTC midnights, the
 * run store's progress and finish writes, and the reader the next run seeds its budget with.
 * Only `Date` is faked, so the database driver keeps its real timers.
 */
const database = useIsolatedTestDatabase();
const DAY_1 = '2026-10-03';
const DAY_3 = '2026-10-05';
const STEP_START = Date.parse('2026-10-03T23:59:59.900Z');
const silent = createLogger({ level: 'silent', destination: { write: () => undefined } });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(STEP_START);
});
afterEach(() => {
  vi.useRealTimers();
});

async function countsOf(runId: string): Promise<Record<string, unknown>> {
  const [row] = await database.db.select().from(ingestRuns).where(eq(ingestRuns.id, runId));
  return (row?.counts ?? {}) as Record<string, unknown>;
}

async function insertRun(input: {
  readonly source: 'openstates' | 'congress_gov';
  readonly startedAt: string;
  readonly status?: 'running' | 'succeeded' | 'failed';
  readonly counts: Readonly<Record<string, unknown>>;
}): Promise<void> {
  await database.db.insert(ingestRuns).values({
    source: input.source,
    scope: input.source === 'openstates' ? 'indiana:bills:2026' : 'federal:bills:119',
    status: input.status ?? 'succeeded',
    startedAt: new Date(input.startedAt),
    counts: input.counts,
  });
}

describe('a step across two UTC midnights, persisted and read back', () => {
  it('the persisted day and count equal what the tracker says today, after every request; the next run seeds from them', async () => {
    const runs = createIngestRunStore(database.db, systemClock);
    const runId = await runs.start({
      source: 'openstates',
      scope: 'indiana:bills:2026',
      since: undefined,
    });
    const meter = createRequestMeter(
      (id, counts) => recordIngestRunApiRequests(database.db, id, counts),
      systemClock,
    );
    meter.beginStep(runId, new Date(Date.now()));
    const tracker = createDailyBudgetTracker({
      host: 'v3.openstates.org',
      limit: 250,
      clock: systemClock,
      logger: silent,
      persistence: { onConsumed: meter.onConsumed },
    });
    const schedule: readonly (readonly [string, number])[] = [
      ['2026-10-03T23:59:59.900Z', 10],
      ['2026-10-04T00:00:00.000Z', 5],
      ['2026-10-05T00:00:00.000Z', 3],
    ];
    for (const [iso, count] of schedule) {
      vi.setSystemTime(Date.parse(iso));
      for (let call = 0; call < count; call += 1) {
        const usage = await tracker.consume();
        const stored = await countsOf(runId);
        expect(stored['apiRequestsLastUtcDay']).toBe(usage.utcDay);
        expect(stored['apiRequestsOnLastUtcDay']).toBe(usage.used);
        expect(await sumApiRequestsOnUtcDay(database.db, 'openstates', usage.utcDay)).toBe(
          usage.used,
        );
      }
    }
    expect(await countsOf(runId)).toMatchObject({
      apiRequests: 18,
      apiRequestsLastUtcDay: DAY_3,
      apiRequestsOnLastUtcDay: 3,
    });

    // A run starting on day 3 at 01:00 sees those 3 (before M1-12 the long step was invisible).
    vi.setSystemTime(Date.parse('2026-10-05T01:00:00.000Z'));
    const seed = await sumApiRequestsOnUtcDay(database.db, 'openstates', DAY_3);
    expect(seed).toBe(3);
    const next = createDailyBudgetTracker({
      host: 'v3.openstates.org',
      limit: 5,
      clock: systemClock,
      logger: silent,
      persistence: { consumedToday: seed },
    });
    await next.consume();
    await next.consume();
    await expect(next.consume()).rejects.toBeInstanceOf(HttpDailyBudgetExhaustedError);
  });

  it('progress and finish writes keep the three meter-only keys while replacing everything else', async () => {
    const runs = createIngestRunStore(database.db, systemClock);
    const runId = await runs.start({
      source: 'openstates',
      scope: 'indiana:bills:2026',
      since: undefined,
    });
    await recordIngestRunApiRequests(database.db, runId, {
      apiRequests: 18,
      lastUtcDay: DAY_3,
      onLastUtcDay: 3,
    });
    await runs.recordProgress(runId, { fetched: 4 });
    expect(await countsOf(runId)).toMatchObject({
      fetched: 4,
      apiRequestsLastUtcDay: DAY_3,
      apiRequestsOnLastUtcDay: 3,
    });
    await runs.finish(runId, {
      status: 'succeeded',
      counts: { fetched: 9, inserted: 2 },
      watermark: null,
      error: null,
    });
    const stored = await countsOf(runId);
    expect(stored).toMatchObject({
      fetched: 9,
      inserted: 2,
      apiRequestsLastUtcDay: DAY_3,
      apiRequestsOnLastUtcDay: 3,
    });
    for (const key of METER_ONLY_COUNT_KEYS) {
      if (key !== 'apiRequestsAfterStartDay') {
        expect(stored).toHaveProperty(key);
      }
    }
    expect(await sumApiRequestsOnUtcDay(database.db, 'openstates', DAY_3)).toBe(3);
  });

  it('a run with no meter keys at all is not disturbed by the merge (no nulls invented)', async () => {
    const runs = createIngestRunStore(database.db, systemClock);
    const runId = await runs.start({
      source: 'congress_gov',
      scope: 'federal:bills:119',
      since: undefined,
    });
    await runs.finish(runId, {
      status: 'succeeded',
      counts: { fetched: 1 },
      watermark: null,
      error: null,
    });
    expect(await countsOf(runId)).toEqual({ fetched: 1 });
  });
});

describe('sumApiRequestsOnUtcDay over mixed histories', () => {
  it('adds new-key rows of any start day, legacy rows by their own rule, any status, only this source', async () => {
    await insertRun({
      source: 'openstates',
      startedAt: '2026-10-03T23:00:00Z',
      counts: { apiRequests: 18, apiRequestsLastUtcDay: DAY_3, apiRequestsOnLastUtcDay: 3 },
    });
    await insertRun({
      source: 'openstates',
      startedAt: '2026-10-05T00:30:00Z',
      status: 'failed',
      counts: { apiRequests: 4 },
    });
    await insertRun({
      source: 'openstates',
      startedAt: '2026-10-04T23:00:00Z',
      counts: { apiRequests: 30, apiRequestsAfterStartDay: 6 },
    });
    await insertRun({
      source: 'openstates',
      startedAt: '2026-10-05T02:00:00Z',
      status: 'running',
      counts: { apiRequests: 2, apiRequestsLastUtcDay: DAY_3, apiRequestsOnLastUtcDay: 2 },
    });
    // Not counted: last day is another day, an unrelated source, a row 8 days old, malformed counts.
    await insertRun({
      source: 'openstates',
      startedAt: '2026-10-04T10:00:00Z',
      counts: { apiRequests: 9, apiRequestsLastUtcDay: '2026-10-04', apiRequestsOnLastUtcDay: 9 },
    });
    await insertRun({
      source: 'congress_gov',
      startedAt: '2026-10-05T01:00:00Z',
      counts: { apiRequests: 500 },
    });
    await insertRun({
      source: 'openstates',
      startedAt: '2026-09-27T00:00:00Z',
      counts: { apiRequests: 77, apiRequestsLastUtcDay: DAY_3, apiRequestsOnLastUtcDay: 77 },
    });
    await insertRun({
      source: 'openstates',
      startedAt: '2026-10-05T03:00:00Z',
      counts: { apiRequests: 'lots', apiRequestsLastUtcDay: 'today' },
    });
    await insertRun({
      source: 'openstates',
      startedAt: '2026-10-05T04:00:00Z',
      counts: { apiRequestsOnLastUtcDay: -5, apiRequestsLastUtcDay: DAY_3 },
    });
    expect(await sumApiRequestsOnUtcDay(database.db, 'openstates', DAY_3)).toBe(3 + 4 + 6 + 2);
    expect(await sumApiRequestsOnUtcDay(database.db, 'congress_gov', DAY_3)).toBe(500);
    expect(await sumApiRequestsOnUtcDay(database.db, 'senate_gov', DAY_3)).toBe(0);
  });

  it('the lookback is exactly seven days before the day starts', async () => {
    const dayStart = Date.parse(`${DAY_3}T00:00:00.000Z`);
    const sevenDays = 7 * 86_400_000;
    await insertRun({
      source: 'openstates',
      startedAt: new Date(dayStart - sevenDays).toISOString(),
      counts: { apiRequests: 5, apiRequestsLastUtcDay: DAY_3, apiRequestsOnLastUtcDay: 5 },
    });
    await insertRun({
      source: 'openstates',
      startedAt: new Date(dayStart - sevenDays - 1).toISOString(),
      counts: { apiRequests: 100, apiRequestsLastUtcDay: DAY_3, apiRequestsOnLastUtcDay: 100 },
    });
    expect(await sumApiRequestsOnUtcDay(database.db, 'openstates', DAY_3)).toBe(5);
  });

  it('a day with no rows is 0, and a malformed day is a RangeError rather than a wrong sum', async () => {
    expect(await sumApiRequestsOnUtcDay(database.db, 'openstates', DAY_1)).toBe(0);
    await expect(sumApiRequestsOnUtcDay(database.db, 'openstates', 'yesterday')).rejects.toThrow(
      RangeError,
    );
    await expect(sumApiRequestsOnUtcDay(database.db, 'openstates', '')).rejects.toThrow(RangeError);
  });

  it("is exact on the midnight boundary: a row whose last day is the day before is not today's", async () => {
    await insertRun({
      source: 'openstates',
      startedAt: '2026-10-04T23:59:59.999Z',
      counts: { apiRequests: 8, apiRequestsLastUtcDay: '2026-10-04', apiRequestsOnLastUtcDay: 8 },
    });
    await insertRun({
      source: 'openstates',
      startedAt: '2026-10-05T00:00:00.000Z',
      counts: { apiRequests: 1, apiRequestsLastUtcDay: DAY_3, apiRequestsOnLastUtcDay: 1 },
    });
    expect(await sumApiRequestsOnUtcDay(database.db, 'openstates', DAY_3)).toBe(1);
    expect(await sumApiRequestsOnUtcDay(database.db, 'openstates', '2026-10-04')).toBe(8);
  });
});
