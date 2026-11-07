import { and, eq, sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { legislativeSessions } from '../schema/legislation.js';
import { districts } from '../schema/people.js';
import { singleRow } from '../testing/rows.js';
import { useTestDatabase } from '../testing/use-test-database.js';
import { seedAll } from './index.js';
import { INDIANA_US_SENATE_DISTRICT_CODE } from './indiana-districts.js';

describe('seedAll', () => {
  const testDatabase = useTestDatabase();

  /** The row's xmin: it changes whenever Postgres writes a new row version. */
  async function districtRowVersion(id: string): Promise<string> {
    return singleRow(
      await testDatabase.db
        .select({ xmin: sql<string>`xmin::text` })
        .from(districts)
        .where(eq(districts.id, id)),
      'district version',
    ).xmin;
  }

  async function snapshotDistricts(): Promise<ReadonlyArray<typeof districts.$inferSelect>> {
    return testDatabase.db.select().from(districts).orderBy(districts.code);
  }

  it('inserts exactly 160 districts and 2 sessions on a fresh database', async () => {
    const report = await seedAll(testDatabase.db);

    expect(report).toEqual({
      districts: { inserted: 160, updated: 0, unchanged: 0, restored: 0 },
      sessions: { inserted: 2, updated: 0, unchanged: 0, restored: 0 },
    });
    const allDistricts = await snapshotDistricts();
    expect(allDistricts).toHaveLength(160);
    const countWhere = (level: string, chamber: string): number =>
      allDistricts.filter((row) => row.level === level && row.chamber === chamber).length;
    expect(countWhere('federal', 'house')).toBe(9);
    expect(countWhere('federal', 'senate')).toBe(1);
    expect(countWhere('state', 'senate')).toBe(50);
    expect(countWhere('state', 'house')).toBe(100);
    expect(allDistricts.every((row) => row.state === 'IN' && row.cycle === '2022')).toBe(true);

    const statewide = allDistricts.find((row) => row.code === INDIANA_US_SENATE_DISTRICT_CODE);
    expect(statewide).toMatchObject({
      number: null,
      censusGeoid: null,
      level: 'federal',
      chamber: 'senate',
    });
    expect(allDistricts.find((row) => row.code === 'IN-CD-07')).toMatchObject({
      censusGeoid: '1807',
      name: "Indiana's 7th congressional district",
    });
    expect(allDistricts.find((row) => row.code === 'IN-HD-100')).toMatchObject({
      censusGeoid: '18100',
    });

    const sessions = await testDatabase.db
      .select()
      .from(legislativeSessions)
      .orderBy(legislativeSessions.level);
    expect(sessions).toHaveLength(2);
    expect(sessions[0]).toMatchObject({
      level: 'federal',
      identifier: '119',
      name: '119th Congress',
      startOn: '2025-01-03',
      endOn: '2027-01-03',
      isActive: false,
    });
    expect(sessions[1]).toMatchObject({
      level: 'state',
      identifier: '2026',
      name: '2026 Regular Session',
      startOn: '2025-11-18',
      endOn: '2026-02-27',
      isActive: true,
    });
  });

  it('is a no-op the second time: same ids, same updated_at, nothing written', async () => {
    await seedAll(testDatabase.db);
    const before = await snapshotDistricts();
    const sessionsBefore = await testDatabase.db.select().from(legislativeSessions);

    const report = await seedAll(testDatabase.db);

    expect(report).toEqual({
      districts: { inserted: 0, updated: 0, unchanged: 160, restored: 0 },
      sessions: { inserted: 0, updated: 0, unchanged: 2, restored: 0 },
    });
    const after = await snapshotDistricts();
    expect(after).toEqual(before);
    expect(await testDatabase.db.select().from(legislativeSessions)).toEqual(sessionsBefore);
  });

  it('repairs a managed column that drifted, keeping the row id', async () => {
    await seedAll(testDatabase.db);
    const original = singleRow(
      await testDatabase.db.select().from(districts).where(eq(districts.code, 'IN-SD-46')),
      'SD 46',
    );
    await testDatabase.db
      .update(districts)
      .set({ name: 'Renamed by accident' })
      .where(eq(districts.id, original.id));
    const driftedVersion = await districtRowVersion(original.id);

    const report = await seedAll(testDatabase.db);

    expect(report.districts).toEqual({ inserted: 0, updated: 1, unchanged: 159, restored: 0 });
    const repaired = singleRow(
      await testDatabase.db.select().from(districts).where(eq(districts.code, 'IN-SD-46')),
      'SD 46 after',
    );
    expect(repaired.id).toBe(original.id);
    expect(repaired.name).toBe('Indiana Senate District 46');
    // The repair wrote a new row version (stamped by the loader); updated_at ordering would flake
    // when the server's clock steps backwards.
    expect(await districtRowVersion(original.id)).not.toBe(driftedVersion);
  });

  it('leaves is_active to ingest: a flipped flag is not reverted', async () => {
    await seedAll(testDatabase.db);
    await testDatabase.db
      .update(legislativeSessions)
      .set({ isActive: false })
      .where(
        and(eq(legislativeSessions.level, 'state'), eq(legislativeSessions.identifier, '2026')),
      );

    const report = await seedAll(testDatabase.db);

    expect(report.sessions).toEqual({ inserted: 0, updated: 0, unchanged: 2, restored: 0 });
    const stateSession = singleRow(
      await testDatabase.db
        .select()
        .from(legislativeSessions)
        .where(eq(legislativeSessions.level, 'state')),
      'state session',
    );
    expect(stateSession.isActive).toBe(false);
  });

  it('a re-seed restores the seeded 2026 dates after they were overwritten (M1-09 A16: seeded dates win)', async () => {
    await seedAll(testDatabase.db);
    const stateSession = and(
      eq(legislativeSessions.level, 'state'),
      eq(legislativeSessions.identifier, '2026'),
    );
    // What an ingest that copied Open States' constitutional-deadline dates would leave behind.
    await testDatabase.db
      .update(legislativeSessions)
      .set({ startOn: '2026-01-09', endOn: '2026-04-29' })
      .where(stateSession);

    const report = await seedAll(testDatabase.db);

    expect(report.sessions).toEqual({ inserted: 0, updated: 1, unchanged: 1, restored: 0 });
    const restored = singleRow(
      await testDatabase.db.select().from(legislativeSessions).where(stateSession),
      'state session',
    );
    expect(restored).toMatchObject({ startOn: '2025-11-18', endOn: '2026-02-27' });
  });
});
