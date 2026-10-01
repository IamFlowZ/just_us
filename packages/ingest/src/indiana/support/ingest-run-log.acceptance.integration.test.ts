/**
 * Acceptance tests for AC7's "tracks daily budget" persistence half: today's Open States usage is
 * summed across every run regardless of status (a killed run spent its requests too), yesterday's
 * runs never count, and the per-request budget hook merges into `ingest_runs.counts` without
 * clobbering the other counts already recorded there.
 */
import { type IngestRunCounts, ingestRuns } from '@just-us/db';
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

const access = useTestDatabase();

/**
 * `IngestRunCounts` only declares the generic keys (fetched/inserted/...); Indiana's real callers
 * pass their own wider, structurally-compatible counts type (e.g. IndianaPeopleRunCounts) that adds
 * apiRequests. A plain `{ apiRequests }` object literal shares no key with the generic interface, so
 * TypeScript flags it as a "weak type" mismatch; this asserts the same real jsonb shape those
 * callers actually write (and, for the malformed-count test, a deliberately wrong value).
 */
function countsWithApiRequests(apiRequests: unknown): IngestRunCounts {
  return { apiRequests } as IngestRunCounts;
}

async function seedRun(input: {
  readonly scope: string;
  readonly startedAt: string;
  readonly status: 'running' | 'succeeded' | 'failed';
  readonly apiRequests: number;
  readonly watermark?: string | null;
}): Promise<string> {
  const runId = await startIngestRun(access.db, {
    source: 'openstates',
    scope: input.scope,
    since: null,
    startedAt: new Date(input.startedAt),
  });
  if (input.status !== 'running') {
    await finishIngestRun(access.db, runId, {
      status: input.status,
      finishedAt: new Date(input.startedAt),
      counts: countsWithApiRequests(input.apiRequests),
      watermark:
        input.watermark === undefined || input.watermark === null
          ? null
          : new Date(input.watermark),
      error: input.status === 'failed' ? 'OPENSTATES_QUOTA_STOP: test' : null,
    });
  } else {
    await recordIngestRunProgress(access.db, runId, countsWithApiRequests(input.apiRequests));
  }
  return runId;
}

describe("sumApiRequestsSince (AC7): today's budget is seeded across every run status", () => {
  it("sums today's succeeded, failed AND still-running rows, excluding yesterday's entirely", async () => {
    await seedRun({
      scope: 'indiana:sessions',
      startedAt: '2026-09-27T01:00:00Z',
      status: 'succeeded',
      apiRequests: 1,
    });
    await seedRun({
      scope: 'indiana:people',
      startedAt: '2026-09-27T02:00:00Z',
      status: 'failed',
      apiRequests: 4,
    });
    await seedRun({
      scope: 'indiana:bills:2026',
      startedAt: '2026-09-27T03:00:00Z',
      status: 'running',
      apiRequests: 10,
    });
    await seedRun({
      scope: 'indiana:bills:2026',
      startedAt: '2026-09-26T23:00:00Z',
      status: 'succeeded',
      apiRequests: 999,
    });

    const sum = await sumApiRequestsSince(
      access.db,
      'openstates',
      new Date('2026-09-27T00:00:00Z'),
    );
    expect(sum).toBe(1 + 4 + 10); // yesterday's 999 excluded entirely
  });

  it('treats a missing or malformed apiRequests count as 0 rather than throwing', async () => {
    const runId = await startIngestRun(access.db, {
      source: 'openstates',
      scope: 'indiana:sessions',
      since: null,
      startedAt: new Date('2026-09-27T01:00:00Z'),
    });
    await access.db
      .update(ingestRuns)
      .set({ counts: countsWithApiRequests('not-a-number') })
      .where(eq(ingestRuns.id, runId));
    const sum = await sumApiRequestsSince(
      access.db,
      'openstates',
      new Date('2026-09-27T00:00:00Z'),
    );
    expect(sum).toBe(0);
  });

  it('only counts the requested source', async () => {
    await access.db.insert(ingestRuns).values({
      source: 'congress_gov',
      scope: 'federal:members:119',
      startedAt: new Date('2026-09-27T01:00:00Z'),
      status: 'succeeded',
      counts: countsWithApiRequests(500),
    });
    const sum = await sumApiRequestsSince(
      access.db,
      'openstates',
      new Date('2026-09-27T00:00:00Z'),
    );
    expect(sum).toBe(0);
  });
});

describe('recordIngestRunApiRequests: merges into counts without clobbering other keys', () => {
  it('sets apiRequests alone, leaving fetched/inserted/etc. exactly as they were', async () => {
    const runId = await startIngestRun(access.db, {
      source: 'openstates',
      scope: 'indiana:bills:2026',
      since: null,
      startedAt: new Date('2026-09-27T01:00:00Z'),
    });
    await recordIngestRunProgress(access.db, runId, { fetched: 20, inserted: 15 });
    await recordIngestRunApiRequests(access.db, runId, 3);
    await recordIngestRunApiRequests(access.db, runId, 4); // simulates a second request landing

    const [row] = await access.db
      .select({ counts: ingestRuns.counts })
      .from(ingestRuns)
      .where(eq(ingestRuns.id, runId));
    expect(row?.counts).toEqual({ fetched: 20, inserted: 15, apiRequests: 4 });
  });
});

describe('findLastSuccessfulWatermark / findLastSuccessfulRunStart', () => {
  it('returns the watermark of the most recently STARTED succeeded run that has one', async () => {
    await seedRun({
      scope: 'indiana:bills:2026',
      startedAt: '2026-09-20T00:00:00Z',
      status: 'succeeded',
      apiRequests: 1,
      watermark: '2026-09-19T00:00:00Z',
    });
    await seedRun({
      scope: 'indiana:bills:2026',
      startedAt: '2026-09-25T00:00:00Z',
      status: 'succeeded',
      apiRequests: 1,
      watermark: '2026-09-24T00:00:00Z',
    });
    // A later-started but FAILED run must not shadow the last successful watermark.
    await seedRun({
      scope: 'indiana:bills:2026',
      startedAt: '2026-09-26T00:00:00Z',
      status: 'failed',
      apiRequests: 1,
    });

    const watermark = await findLastSuccessfulWatermark(access.db, 'indiana:bills:2026');
    expect(watermark?.toISOString()).toBe('2026-09-24T00:00:00.000Z');
  });

  it('returns null when no run of that scope has ever succeeded', async () => {
    await seedRun({
      scope: 'indiana:bills:2026',
      startedAt: '2026-09-20T00:00:00Z',
      status: 'failed',
      apiRequests: 1,
    });
    expect(await findLastSuccessfulWatermark(access.db, 'indiana:bills:2026')).toBeNull();
  });

  it("findLastSuccessfulRunStart is P in the design's observation window: the last succeeded run's started_at", async () => {
    await seedRun({
      scope: 'indiana:people',
      startedAt: '2026-10-30T08:00:00Z',
      status: 'succeeded',
      apiRequests: 3,
    });
    const start = await findLastSuccessfulRunStart(access.db, 'indiana:people');
    expect(start?.toISOString()).toBe('2026-10-30T08:00:00.000Z');
  });

  it('a quota-stopped run never becomes the "last successful" run for either helper', async () => {
    await seedRun({
      scope: 'indiana:people',
      startedAt: '2026-10-30T08:00:00Z',
      status: 'succeeded',
      apiRequests: 3,
    });
    await seedRun({
      scope: 'indiana:people',
      startedAt: '2026-11-05T08:00:00Z',
      status: 'failed',
      apiRequests: 1,
    });
    const start = await findLastSuccessfulRunStart(access.db, 'indiana:people');
    expect(start?.toISOString()).toBe('2026-10-30T08:00:00.000Z');
  });
});
