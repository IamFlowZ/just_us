/**
 * Independent, end-to-end acceptance test for card M1-05's first acceptance criterion, run through
 * the real entry point and a real database (not just the pure mapper): "Crosswalk loads lis,
 * bioguide, govtrack, opensecrets, fec, wikidata identifiers into legislator_identifiers for current
 * senators; Young = S391 and Banks = S429 resolve." Also checks idempotency and the dry-run
 * contract. Independent of legislator-crosswalk.integration.test.ts.
 */
import { ingestRuns, legislatorIdentifiers } from '@just-us/db';
import { useTestDatabase } from '@just-us/db/testing';
import { describe, expect, it } from 'vitest';
import { createSenateVotesDependencies } from '../federal/senate/senate-votes-dependencies.js';
import { createSenateVotesReader } from '../federal/senate/senate-votes-reader.js';
import {
  createCapturingLogger,
  insertFederalLegislators,
} from '../federal/senate/testing/database-fixtures.js';
import {
  createManualClock,
  createTestHttpClient,
  replayFixtures,
} from '../federal/senate/testing/test-http.js';
import { runLegislatorCrosswalk } from './legislator-crosswalk.js';

describe('runLegislatorCrosswalk: acceptance criterion 1, end to end', () => {
  const testDatabase = useTestDatabase();
  const clock = createManualClock(new Date('2026-09-27T12:00:00Z'));

  function dependencies(dryRun = false) {
    return createSenateVotesDependencies(
      {
        db: testDatabase.db,
        http: createTestHttpClient(replayFixtures()),
        logger: createCapturingLogger().logger,
        clock,
      },
      { dryRun },
    );
  }

  it('Young resolves to lis S391 and Banks to lis S429 through the real reader after a real run', async () => {
    await insertFederalLegislators(testDatabase.db);
    const report = await runLegislatorCrosswalk(dependencies());
    expect(report.status).toBe('succeeded');

    const lisMap = await createSenateVotesReader(testDatabase.db).loadLisLegislatorIds();
    const rows = await testDatabase.db.select().from(legislatorIdentifiers);
    const young = rows.find((row) => row.scheme === 'bioguide' && row.value === 'Y000064');
    const banks = rows.find((row) => row.scheme === 'bioguide' && row.value === 'B001299');
    expect(young).toBeDefined();
    expect(banks).toBeDefined();
    expect(lisMap.get('S391')).toBe(young?.legislatorId);
    expect(lisMap.get('S429')).toBe(banks?.legislatorId);

    for (const scheme of ['govtrack', 'opensecrets', 'fec', 'wikidata']) {
      expect(
        rows.some((row) => row.legislatorId === young?.legislatorId && row.scheme === scheme),
      ).toBe(true);
      expect(
        rows.some((row) => row.legislatorId === banks?.legislatorId && row.scheme === scheme),
      ).toBe(true);
    }
  });

  it('a second run is a true no-op: identical rows, one new ingest_runs row', async () => {
    await insertFederalLegislators(testDatabase.db);
    await runLegislatorCrosswalk(dependencies());
    const before = await testDatabase.db.select().from(legislatorIdentifiers);
    const second = await runLegislatorCrosswalk(dependencies());
    const after = await testDatabase.db.select().from(legislatorIdentifiers);
    expect(second.counts).toMatchObject({ inserted: 0, updated: 0, failed: 0 });
    expect(after).toEqual(before);
    expect(await testDatabase.db.select().from(ingestRuns)).toHaveLength(2);
  });

  it('dry run writes no identifiers and no ingest_runs row', async () => {
    await insertFederalLegislators(testDatabase.db);
    // The members step's bioguide rows (M1-08: the fixture writes them, as production does).
    const before = await testDatabase.db.select().from(legislatorIdentifiers);
    const report = await runLegislatorCrosswalk(dependencies(true));
    expect(report.counts.inserted).toBeGreaterThan(0); // it still reports what WOULD be written
    expect(await testDatabase.db.select().from(legislatorIdentifiers)).toEqual(before);
    expect(await testDatabase.db.select().from(ingestRuns)).toEqual([]);
  });
});
