import {
  bills,
  ingestRuns,
  legislativeSessions,
  legislatorIdentifiers,
  legislators,
} from '@just-us/db';
import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { seedReferenceData } from '../federal/testing/federal-database.js';
import { FIXED_NOW, FROZEN_CLOCK } from '../federal/testing/federal-fixtures.js';
import { useIsolatedTestDatabase } from '../federal/testing/isolated-test-database.js';
import { withTryAdvisoryLock } from './advisory-lock.js';
import { insertBillIfAbsent } from './ensure-partial-bill.js';
import { IngestAlreadyRunningError } from './errors.js';
import {
  ABANDONED_RUN_ERROR,
  createDryRunIngestRunStore,
  createIngestRunStore,
} from './ingest-run-store.js';
import { ensureLegislativeSession, findLegislativeSessionId } from './legislative-sessions.js';
import { loadLegislatorIdsByIdentifier } from './legislator-resolution.js';

const database = useIsolatedTestDatabase();
const LOCK_KEY = 0x4a55_0104;

describe('ingest run store', () => {
  it('opens and finishes a run with counts and a watermark', async () => {
    const runs = createIngestRunStore(database.db, FROZEN_CLOCK);
    const runId = await runs.start({
      source: 'congress_gov',
      scope: 'federal:bills:119',
      since: new Date('2026-09-24T00:00:00Z'),
    });
    const [running] = await database.db.select().from(ingestRuns).where(eq(ingestRuns.id, runId));
    expect(running).toMatchObject({
      status: 'running',
      since: new Date('2026-09-24T00:00:00Z'),
      startedAt: new Date(FIXED_NOW),
    });
    await runs.finish(runId, {
      status: 'succeeded',
      counts: {
        fetched: 3,
        inserted: 1,
        updated: 1,
        unchanged: 1,
        restored: 0,
        removed: 2,
        skipped: 0,
        failed: 0,
      },
      watermark: new Date('2026-09-26T00:00:00Z'),
      error: null,
    });
    const [finished] = await database.db.select().from(ingestRuns).where(eq(ingestRuns.id, runId));
    expect(finished).toMatchObject({
      status: 'succeeded',
      counts: {
        fetched: 3,
        inserted: 1,
        updated: 1,
        unchanged: 1,
        restored: 0,
        removed: 2,
        skipped: 0,
        failed: 0,
      },
      watermark: new Date('2026-09-26T00:00:00Z'),
      finishedAt: new Date(FIXED_NOW),
      error: null,
    });
    await expect(
      runs.finish('00000000-0000-0000-0000-000000000000', {
        status: 'failed',
        counts: {},
        watermark: null,
        error: 'x',
      }),
    ).rejects.toThrow(/not found/);
  });

  it('reads the last successful watermark and full pass per scope, ignoring failures', async () => {
    const at = (iso: string) => new Date(iso);
    await database.db.insert(ingestRuns).values([
      {
        source: 'congress_gov',
        scope: 'federal:bills:119',
        status: 'succeeded',
        startedAt: at('2026-09-20T00:00:00Z'),
        since: null,
        watermark: at('2026-09-20T00:00:00Z'),
      },
      {
        source: 'congress_gov',
        scope: 'federal:bills:119',
        status: 'succeeded',
        startedAt: at('2026-09-21T00:00:00Z'),
        since: at('2026-09-19T00:00:00Z'),
        watermark: at('2026-09-21T00:00:00Z'),
      },
      {
        source: 'congress_gov',
        scope: 'federal:bills:119',
        status: 'failed',
        startedAt: at('2026-09-22T00:00:00Z'),
        watermark: at('2026-09-22T00:00:00Z'),
      },
      {
        source: 'senate_gov',
        scope: 'federal:bills:119',
        status: 'succeeded',
        startedAt: at('2026-09-23T00:00:00Z'),
        watermark: at('2026-09-23T00:00:00Z'),
      },
    ]);
    const runs = createIngestRunStore(database.db, FROZEN_CLOCK);
    expect(await runs.lastSuccessfulWatermark('congress_gov', 'federal:bills:119')).toEqual(
      at('2026-09-21T00:00:00Z'),
    );
    expect(await runs.lastSuccessfulFullPass('congress_gov', 'federal:bills:119')).toEqual(
      at('2026-09-20T00:00:00Z'),
    );
    expect(await runs.lastSuccessfulWatermark('congress_gov', 'federal:members:119')).toBeNull();
  });

  it('abandons stale running rows under a prefix only', async () => {
    await database.db.insert(ingestRuns).values([
      { source: 'congress_gov', scope: 'federal:votes:119-2', status: 'running' },
      { source: 'congress_gov', scope: 'indiana:bills:2026', status: 'running' },
      { source: 'senate_gov', scope: 'federal:votes:119-2', status: 'running' },
    ]);
    const runs = createIngestRunStore(database.db, FROZEN_CLOCK);
    expect(await runs.abandonStaleRuns('congress_gov', 'federal:')).toBe(1);
    const rows = await database.db
      .select({
        scope: ingestRuns.scope,
        source: ingestRuns.source,
        status: ingestRuns.status,
        error: ingestRuns.error,
      })
      .from(ingestRuns);
    expect(rows.filter((row) => row.status === 'failed')).toEqual([
      {
        scope: 'federal:votes:119-2',
        source: 'congress_gov',
        status: 'failed',
        error: ABANDONED_RUN_ERROR,
      },
    ]);
  });

  it('writes nothing in a dry run but still reads watermarks', async () => {
    await database.db.insert(ingestRuns).values({
      source: 'congress_gov',
      scope: 'federal:bills:119',
      status: 'succeeded',
      watermark: new Date('2026-09-20T00:00:00Z'),
    });
    const runs = createDryRunIngestRunStore(database.db);
    const runId = await runs.start({
      source: 'congress_gov',
      scope: 'federal:bills:119',
      since: undefined,
    });
    await runs.finish(runId, {
      status: 'succeeded',
      counts: {},
      watermark: new Date(),
      error: null,
    });
    expect(await runs.abandonStaleRuns('congress_gov', 'federal:')).toBe(0);
    expect(await database.db.select().from(ingestRuns)).toHaveLength(1);
    expect(await runs.lastSuccessfulWatermark('congress_gov', 'federal:bills:119')).toEqual(
      new Date('2026-09-20T00:00:00Z'),
    );
  });
});

describe('withTryAdvisoryLock', () => {
  it('fails fast while another session holds the lock, and releases it afterwards', async () => {
    const inner = await withTryAdvisoryLock(database.pool, LOCK_KEY, () =>
      withTryAdvisoryLock(database.pool, LOCK_KEY, () => Promise.resolve('unreachable')).catch(
        (error: unknown) => error,
      ),
    );
    expect(inner).toBeInstanceOf(IngestAlreadyRunningError);
    expect(await withTryAdvisoryLock(database.pool, LOCK_KEY, () => Promise.resolve('again'))).toBe(
      'again',
    );
  });

  it('surfaces the work’s own error and still releases the lock', async () => {
    await expect(
      withTryAdvisoryLock(database.pool, LOCK_KEY, () => Promise.reject(new Error('boom'))),
    ).rejects.toThrow('boom');
    expect(await withTryAdvisoryLock(database.pool, LOCK_KEY, () => Promise.resolve(1))).toBe(1);
  });
});

describe('sessions, identifiers and partial bills', () => {
  it('ensures a session without rewriting the seeded row', async () => {
    await seedReferenceData(database.db);
    const seededId = await findLegislativeSessionId(database.db, 'federal', '119');
    const [before] = await database.db
      .select()
      .from(legislativeSessions)
      .where(eq(legislativeSessions.identifier, '119'));
    const id = await ensureLegislativeSession(database.db, {
      level: 'federal',
      identifier: '119',
      name: '119th Congress',
      classification: 'regular',
      startOn: '2025-01-03',
      endOn: '2027-01-03',
    });
    const [after] = await database.db
      .select()
      .from(legislativeSessions)
      .where(eq(legislativeSessions.identifier, '119'));
    expect(id).toBe(seededId);
    expect(after).toEqual(before);
    expect(await findLegislativeSessionId(database.db, 'federal', '120')).toBeNull();
  });

  it('resolves legislators by identifier scheme', async () => {
    const [legislator] = await database.db
      .insert(legislators)
      .values({
        level: 'federal',
        source: 'congress_gov',
        sourceId: 'B001299',
        slug: 'jim-banks',
        displayName: 'Jim Banks',
      })
      .returning({ id: legislators.id });
    await database.db.insert(legislatorIdentifiers).values([
      { legislatorId: legislator?.id ?? '', scheme: 'bioguide', value: 'B001299' },
      { legislatorId: legislator?.id ?? '', scheme: 'lis', value: 'S436' },
    ]);
    expect(
      Object.fromEntries(await loadLegislatorIdsByIdentifier(database.db, 'bioguide')),
    ).toEqual({ B001299: legislator?.id });
    expect(Object.fromEntries(await loadLegislatorIdsByIdentifier(database.db, 'lis'))).toEqual({
      S436: legislator?.id,
    });
  });

  it('inserts a bill only when absent and never touches an existing one', async () => {
    await seedReferenceData(database.db);
    const sessionId = (await findLegislativeSessionId(database.db, 'federal', '119')) ?? '';
    const row = {
      level: 'federal',
      source: 'congress_gov',
      sourceId: '119-hr-5103',
      sessionId,
      chamber: 'house',
      billType: 'hr',
      number: 5103,
      identifier: 'H.R. 5103',
      slug: 'hr-5103-119',
      title: 'H.R. 5103',
    } as const;
    const first = await insertBillIfAbsent(database.db, row);
    expect(first.created).toBe(true);
    await database.db
      .update(bills)
      .set({ title: 'Hydrated title', detailFetchedAt: new Date(FIXED_NOW) })
      .where(eq(bills.id, first.billId));
    const [before] = await database.db.select().from(bills);
    const second = await insertBillIfAbsent(database.db, row);
    expect(second).toEqual({ billId: first.billId, created: false });
    expect(await database.db.select().from(bills)).toEqual([before]);
  });
});
