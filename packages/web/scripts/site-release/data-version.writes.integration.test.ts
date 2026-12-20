/**
 * readDataVersion must grow for every succeeded run that changed what the site shows (M2-10 tester).
 * The loaders record some writes under keys other than inserted/updated/restored/removed:
 * `deactivated` (a legislator who left the current list) and `termsOpened`/`termsClosed`
 * (people-step: a seat changing hands can be a pure term change with no legislator row written).
 */
import { type IngestRunInsert, ingestRuns } from '@just-us/db';
import { useTestDatabase } from '@just-us/db/testing';
import { describe, expect, it } from 'vitest';
import { readDataVersion } from './data-version.js';

const run = (counts: Record<string, number>): IngestRunInsert => ({
  source: 'congress_gov',
  scope: 'federal:members',
  status: 'succeeded',
  finishedAt: new Date('2026-12-19T12:00:00Z'),
  counts,
});

describe('readDataVersion and writes recorded under other keys', () => {
  const testDatabase = useTestDatabase();

  it.each(['deactivated', 'termsOpened', 'termsClosed', 'termsRestored'])(
    'a succeeded run whose only write is %s grows the data version',
    async (counter) => {
      await testDatabase.db
        .insert(ingestRuns)
        .values(run({ fetched: 10, unchanged: 10, [counter]: 1 }));
      expect(await readDataVersion(testDatabase.db)).toBe(1);
    },
  );

  it('a run with only a fetched count and every counter at zero does not', async () => {
    await testDatabase.db.insert(ingestRuns).values(
      run({
        fetched: 535,
        inserted: 0,
        updated: 0,
        unchanged: 535,
        restored: 0,
        removed: 0,
        skipped: 0,
        failed: 0,
        deactivated: 0,
        termsOpened: 0,
        termsClosed: 0,
      }),
    );
    expect(await readDataVersion(testDatabase.db)).toBe(0);
  });

  it('counts are tolerant of non-numeric or missing values in counts', async () => {
    await testDatabase.db
      .insert(ingestRuns)
      .values([
        run({}),
        { ...run({}), counts: { failedByKind: { transport: 2 }, retriedKeys: ['a'] } as never },
      ]);
    expect(await readDataVersion(testDatabase.db)).toBe(0);
  });
});
