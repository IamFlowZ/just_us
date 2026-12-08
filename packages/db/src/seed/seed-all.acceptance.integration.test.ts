/**
 * Independent acceptance tests for `seedAll` against card M1-02's seed acceptance criterion:
 * "Seed inserts 160 Indiana district rows ... plus sessions federal:119 and state:2026; seeding
 * twice is a no-op." Derived from the card and docs/design/schema.md, not from the implementer's
 * own seed/seed.integration.test.ts.
 */
import { describe, expect, it } from 'vitest';
import { legislativeSessions } from '../schema/legislation.js';
import { districts } from '../schema/people.js';
import { useTestDatabase } from '../testing/use-test-database.js';
import { seedAll } from './index.js';

function sortedEntries<V>(map: ReadonlyMap<string, V>): ReadonlyArray<readonly [string, V]> {
  return [...map.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
}

describe('seedAll: acceptance (M1-02)', () => {
  const testDatabase = useTestDatabase();

  it('inserts exactly 160 districts and the two tracked sessions, matching the documented spot-check rows', async () => {
    const { db } = testDatabase;
    const report = await seedAll(db);

    expect(report.districts).toEqual({ inserted: 160, updated: 0, unchanged: 0, restored: 0 });
    expect(report.sessions).toEqual({ inserted: 3, updated: 0, unchanged: 0, restored: 0 });

    const allDistricts = await db.select().from(districts);
    expect(allDistricts).toHaveLength(160);
    const byCode = new Map(allDistricts.map((row) => [row.code, row]));
    expect(byCode.get('IN-CD-07')).toMatchObject({ censusGeoid: '1807', number: 7 });
    expect(byCode.get('IN-US-SEN')).toMatchObject({ censusGeoid: null, number: null });
    expect(byCode.get('IN-SD-46')).toMatchObject({ censusGeoid: '18046', number: 46 });
    expect(byCode.get('IN-HD-97')).toMatchObject({ censusGeoid: '18097', number: 97 });
    expect(byCode.get('IN-HD-100')).toMatchObject({ censusGeoid: '18100', number: 100 });

    const sessions = await db.select().from(legislativeSessions);
    // M2-12 added state:2027, which took over is_active from 2026.
    expect(sessions).toHaveLength(3);
    const federal = sessions.find((row) => row.level === 'federal' && row.identifier === '119');
    const state = sessions.find((row) => row.level === 'state' && row.identifier === '2026');
    expect(federal).toMatchObject({
      name: '119th Congress',
      startOn: '2025-01-03',
      endOn: '2027-01-03',
      isActive: false,
    });
    expect(state).toMatchObject({
      name: '2026 Regular Session',
      startOn: '2025-11-18',
      endOn: '2026-02-27',
      isActive: false,
    });
    expect(
      sessions.find((row) => row.level === 'state' && row.identifier === '2027'),
    ).toMatchObject({ startOn: '2026-11-17', endOn: '2027-04-29', isActive: true });
  });

  it('a second run is a no-op: every district and session keeps its id', async () => {
    const { db } = testDatabase;
    await seedAll(db);
    const districtIdsBefore = new Map(
      (await db.select().from(districts)).map((row) => [row.code, row.id]),
    );
    const sessionIdsBefore = new Map(
      (await db.select().from(legislativeSessions)).map((row) => [
        `${row.level}:${row.identifier}`,
        row.id,
      ]),
    );

    const report = await seedAll(db);

    expect(report.districts).toEqual({ inserted: 0, updated: 0, unchanged: 160, restored: 0 });
    expect(report.sessions).toEqual({ inserted: 0, updated: 0, unchanged: 3, restored: 0 });
    const districtIdsAfter = new Map(
      (await db.select().from(districts)).map((row) => [row.code, row.id]),
    );
    const sessionIdsAfter = new Map(
      (await db.select().from(legislativeSessions)).map((row) => [
        `${row.level}:${row.identifier}`,
        row.id,
      ]),
    );
    expect(sortedEntries(districtIdsAfter)).toEqual(sortedEntries(districtIdsBefore));
    expect(sortedEntries(sessionIdsAfter)).toEqual(sortedEntries(sessionIdsBefore));
  });
});
