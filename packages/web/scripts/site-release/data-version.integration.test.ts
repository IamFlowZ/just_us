/** readDataVersion over ingest_runs (M2-10 §3.3), through the test database's owner connection. */
import { type IngestRunInsert, ingestRuns } from '@just-us/db';
import { useTestDatabase } from '@just-us/db/testing';
import { describe, expect, it } from 'vitest';
import { readDataVersion } from './data-version.js';

const run = (overrides: Partial<IngestRunInsert>): IngestRunInsert => ({
  source: 'openstates',
  scope: 'indiana:bills:2026',
  status: 'succeeded',
  finishedAt: new Date('2026-12-19T12:00:00Z'),
  counts: {},
  ...overrides,
});

describe('readDataVersion', () => {
  const testDatabase = useTestDatabase();

  it('is 0 with no runs', async () => {
    expect(await readDataVersion(testDatabase.db)).toBe(0);
  });

  it('ignores succeeded no-op runs and failed or running runs that wrote', async () => {
    await testDatabase.db
      .insert(ingestRuns)
      .values([
        run({ counts: { fetched: 40, unchanged: 40, inserted: 0, updated: 0 } }),
        run({ counts: {} }),
        run({ status: 'failed', counts: { inserted: 3 } }),
        run({ status: 'running', counts: { updated: 2 } }),
      ]);
    expect(await readDataVersion(testDatabase.db)).toBe(0);
  });

  it.each(['inserted', 'updated', 'restored', 'removed'] as const)(
    'counts a succeeded run whose only write is %s',
    async (counter) => {
      await testDatabase.db.insert(ingestRuns).values(run({ counts: { [counter]: 1 } }));
      expect(await readDataVersion(testDatabase.db)).toBe(1);
    },
  );

  it('ignores a page-view fold that wrote rows: it must not rebuild the site (M2-25)', async () => {
    await testDatabase.db
      .insert(ingestRuns)
      .values([
        run({ counts: { inserted: 1 } }),
        run({ source: 'access_log', scope: 'page_views:2026-12-28', counts: { inserted: 40 } }),
      ]);
    expect(await readDataVersion(testDatabase.db)).toBe(1);
  });

  it('grows by one per writing run', async () => {
    await testDatabase.db
      .insert(ingestRuns)
      .values([run({ counts: { inserted: 5 } }), run({ counts: { updated: 1 } })]);
    const before = await readDataVersion(testDatabase.db);
    await testDatabase.db.insert(ingestRuns).values(run({ counts: { removed: 2 } }));
    expect(before).toBe(2);
    expect(await readDataVersion(testDatabase.db)).toBe(3);
  });
});
