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
