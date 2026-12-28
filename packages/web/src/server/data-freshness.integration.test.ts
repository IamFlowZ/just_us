import { ingestRuns } from '@just-us/db';
import { useTestDatabase } from '@just-us/db/testing';
import { describe, expect, it } from 'vitest';
import { readDataFreshness } from './data-freshness.js';

describe('readDataFreshness', () => {
  const testDatabase = useTestDatabase();

  it('is never-loaded on an empty ingest_runs', async () => {
    expect(await readDataFreshness(testDatabase.db)).toEqual({ kind: 'never-loaded' });
  });

  it('is never-loaded when no run has succeeded', async () => {
    await testDatabase.db.insert(ingestRuns).values([
      { source: 'congress_gov', scope: 'federal:bills:119', status: 'running' },
      {
        source: 'congress_gov',
        scope: 'federal:bills:119',
        status: 'failed',
        finishedAt: new Date('2026-11-14T10:00:00.000Z'),
      },
    ]);
    expect(await readDataFreshness(testDatabase.db)).toEqual({ kind: 'never-loaded' });
  });

  it('ignores a later page-view fold: it loads no legislative data (M2-25)', async () => {
    const lastIngest = new Date('2026-12-27T10:00:00.000Z');
    await testDatabase.db.insert(ingestRuns).values({
      source: 'access_log',
      scope: 'page_views:2026-12-28',
      status: 'succeeded',
      finishedAt: new Date('2026-12-29T00:20:05.000Z'),
      counts: { inserted: 40 },
    });
    expect(await readDataFreshness(testDatabase.db)).toEqual({ kind: 'never-loaded' });
    await testDatabase.db.insert(ingestRuns).values({
      source: 'openstates',
      scope: 'indiana:bills:2027',
      status: 'succeeded',
      finishedAt: lastIngest,
    });
    expect(await readDataFreshness(testDatabase.db)).toEqual({
      kind: 'loaded',
      lastSuccessfulRunFinishedAt: lastIngest,
    });
  });

  it('takes the latest finish of succeeded runs, ignoring running and failed ones', async () => {
    await testDatabase.db.insert(ingestRuns).values([
      {
        source: 'congress_gov',
        scope: 'federal:bills:119',
        status: 'succeeded',
        finishedAt: new Date('2026-11-13T10:00:00.000Z'),
      },
      {
        source: 'openstates',
        scope: 'indiana:bills:2026',
        status: 'succeeded',
        finishedAt: new Date('2026-11-14T10:00:00.000Z'),
      },
      {
        source: 'congress_gov',
        scope: 'federal:bills:119',
        status: 'failed',
        finishedAt: new Date('2026-11-15T10:00:00.000Z'),
      },
      { source: 'congress_gov', scope: 'federal:members:119', status: 'running' },
    ]);
    expect(await readDataFreshness(testDatabase.db)).toEqual({
      kind: 'loaded',
      lastSuccessfulRunFinishedAt: new Date('2026-11-14T10:00:00.000Z'),
    });
  });
});
