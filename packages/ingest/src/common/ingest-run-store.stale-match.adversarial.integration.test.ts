/**
 * M1-13 §11 (M1-09 R2), tester: abandonStaleRuns' exact scope vs ':'-bounded family, against the real
 * database. Rows are inserted directly so no code under test chooses the fixtures.
 */
import { ingestRuns } from '@just-us/db';
import { systemClock } from '@just-us/shared';
import { describe, expect, it } from 'vitest';
import { useIsolatedTestDatabase } from '../federal/testing/isolated-test-database.js';
import {
  ABANDONED_RUN_ERROR,
  createDryRunIngestRunStore,
  createIngestRunStore,
  type StaleRunMatch,
} from './ingest-run-store.js';

const database = useIsolatedTestDatabase();

async function seed(): Promise<void> {
  await database.db.insert(ingestRuns).values([
    { source: 'openstates', scope: 'indiana:bills:2018', status: 'running' },
    { source: 'openstates', scope: 'indiana:bills:2018ss1', status: 'running' },
    { source: 'openstates', scope: 'indiana:bills:2018ss1', status: 'succeeded' },
    { source: 'openstates', scope: 'indiana:people', status: 'running' },
    { source: 'openstates', scope: 'indianapolis:x', status: 'running' },
    { source: 'congress_gov', scope: 'federal:bills:119', status: 'running' },
    { source: 'congress_gov', scope: 'indiana:bills:2018', status: 'running' },
  ]);
}

async function runningScopes(): Promise<readonly string[]> {
  const rows = await database.db.select().from(ingestRuns);
  return rows
    .filter((row) => row.status === 'running')
    .map((row) => `${row.source}/${row.scope}`)
    .toSorted();
}

describe('abandonStaleRuns match semantics', () => {
  it('an exact scope never touches a longer scope that extends it, nor another source', async () => {
    await seed();
    const runs = createIngestRunStore(database.db, systemClock);
    expect(await runs.abandonStaleRuns('openstates', { scope: 'indiana:bills:2018' })).toBe(1);
    expect(await runningScopes()).toEqual([
      'congress_gov/federal:bills:119',
      'congress_gov/indiana:bills:2018',
      'openstates/indiana:bills:2018ss1',
      'openstates/indiana:people',
      'openstates/indianapolis:x',
    ]);
    const closed = (await database.db.select().from(ingestRuns)).filter(
      (row) => row.error === ABANDONED_RUN_ERROR,
    );
    expect(closed).toHaveLength(1);
    expect(closed[0]).toMatchObject({ status: 'failed', scope: 'indiana:bills:2018' });
    expect(closed[0]?.finishedAt).not.toBeNull();
  });

  it('the indiana: family closes every running indiana scope of that source only, never federal: or a succeeded row', async () => {
    await seed();
    const runs = createIngestRunStore(database.db, systemClock);
    expect(await runs.abandonStaleRuns('openstates', { scopePrefix: 'indiana:' })).toBe(3);
    expect(await runningScopes()).toEqual([
      'congress_gov/federal:bills:119',
      'congress_gov/indiana:bills:2018',
      'openstates/indianapolis:x',
    ]);
    const succeeded = (await database.db.select().from(ingestRuns)).filter(
      (row) => row.status === 'succeeded',
    );
    expect(succeeded).toHaveLength(1);
    expect(succeeded[0]?.error).toBeNull();
  });

  it('the federal: family leaves indiana rows alone', async () => {
    await seed();
    const runs = createIngestRunStore(database.db, systemClock);
    expect(await runs.abandonStaleRuns('congress_gov', { scopePrefix: 'federal:' })).toBe(1);
    expect((await runningScopes()).filter((entry) => entry.startsWith('openstates/'))).toHaveLength(
      4,
    );
  });

  it('LIKE metacharacters in a scope or prefix are literal', async () => {
    await database.db.insert(ingestRuns).values([
      { source: 'openstates', scope: 'indiana:a_b', status: 'running' },
      { source: 'openstates', scope: 'indiana:axb', status: 'running' },
      { source: 'openstates', scope: 'indiana:%', status: 'running' },
    ]);
    const runs = createIngestRunStore(database.db, systemClock);
    expect(await runs.abandonStaleRuns('openstates', { scope: 'indiana:a_b' })).toBe(1);
    expect(await runs.abandonStaleRuns('openstates', { scope: 'indiana:%' })).toBe(1);
    expect(await runningScopes()).toEqual(['openstates/indiana:axb']);
    await database.db
      .insert(ingestRuns)
      .values({ source: 'openstates', scope: 'a%b:z', status: 'running' });
    expect(await runs.abandonStaleRuns('openstates', { scopePrefix: '%:' })).toBe(0);
    expect(await runs.abandonStaleRuns('openstates', { scopePrefix: '_:' })).toBe(0);
  });

  it.each<[string, unknown]>([
    ['indiana (no colon)', { scopePrefix: 'indiana' }],
    ['indiana:bills (no trailing colon)', { scopePrefix: 'indiana:bills' }],
    ['empty prefix', { scopePrefix: '' }],
    ['a lone colon', { scopePrefix: ':' }],
    ['empty exact scope', { scope: '' }],
  ])('rejects %s before any write, on both stores', async (_name, match) => {
    await seed();
    const before = await runningScopes();
    const store = createIngestRunStore(database.db, systemClock);
    await expect(store.abandonStaleRuns('openstates', match as StaleRunMatch)).rejects.toThrow(
      RangeError,
    );
    await expect(
      createDryRunIngestRunStore(database.db).abandonStaleRuns(
        'openstates',
        match as StaleRunMatch,
      ),
    ).rejects.toThrow(RangeError);
    expect(await runningScopes()).toEqual(before);
  });

  it('is idempotent: a second sweep closes nothing', async () => {
    await seed();
    const runs = createIngestRunStore(database.db, systemClock);
    await runs.abandonStaleRuns('openstates', { scopePrefix: 'indiana:' });
    expect(await runs.abandonStaleRuns('openstates', { scopePrefix: 'indiana:' })).toBe(0);
  });
});
