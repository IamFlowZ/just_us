import { and, eq, sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { bills, legislativeSessions } from '../schema/legislation.js';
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

  async function activeStateIdentifiers(): Promise<ReadonlyArray<string>> {
    const rows = await testDatabase.db
      .select({ identifier: legislativeSessions.identifier })
      .from(legislativeSessions)
      .where(and(eq(legislativeSessions.level, 'state'), eq(legislativeSessions.isActive, true)))
      .orderBy(legislativeSessions.identifier);
    return rows.map((row) => row.identifier);
  }

  async function snapshotDistricts(): Promise<ReadonlyArray<typeof districts.$inferSelect>> {
    return testDatabase.db.select().from(districts).orderBy(districts.code);
  }

  it('inserts exactly 160 districts and 3 sessions on a fresh database', async () => {
    const report = await seedAll(testDatabase.db);

    expect(report).toEqual({
      districts: { inserted: 160, updated: 0, unchanged: 0, restored: 0 },
      sessions: { inserted: 3, updated: 0, unchanged: 0, restored: 0 },
      activatedSessions: [{ level: 'state', identifier: '2027' }],
      sessionActiveFlagsChanged: 0,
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
      .orderBy(legislativeSessions.level, legislativeSessions.identifier);
    expect(sessions).toHaveLength(3);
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
      isActive: false,
    });
    expect(sessions[2]).toMatchObject({
      level: 'state',
      identifier: '2027',
      name: '2027 Regular Session',
      classification: 'regular',
      startOn: '2026-11-17',
      endOn: '2027-04-29',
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
      sessions: { inserted: 0, updated: 0, unchanged: 3, restored: 0 },
      activatedSessions: [],
      sessionActiveFlagsChanged: 0,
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
    // What `ingest indiana` does while Open States does not list 2027 yet.
    await testDatabase.db
      .update(legislativeSessions)
      .set({ isActive: sql`(${legislativeSessions.identifier} = '2026')` })
      .where(eq(legislativeSessions.level, 'state'));

    const report = await seedAll(testDatabase.db);

    expect(report).toMatchObject({
      sessions: { inserted: 0, updated: 0, unchanged: 3, restored: 0 },
      activatedSessions: [],
      sessionActiveFlagsChanged: 0,
    });
    expect(await activeStateIdentifiers()).toEqual(['2026']);
  });

  describe('the 2027 cutover on a database seeded before it (M2-12)', () => {
    /** The database as the pre-2027 seed and Indiana ingest left it: 2026 active. */
    async function buildPreCutoverDatabase(): Promise<{ readonly session2026Id: string }> {
      const inserted = await testDatabase.db
        .insert(legislativeSessions)
        .values([
          {
            level: 'federal',
            identifier: '119',
            name: '119th Congress',
            classification: 'regular',
            startOn: '2025-01-03',
            endOn: '2027-01-03',
          },
          {
            level: 'state',
            identifier: '2025',
            name: '2025 Regular Session',
            classification: 'regular',
            startOn: '2025-01-09',
            endOn: '2025-04-29',
            isActive: false,
          },
          {
            level: 'state',
            identifier: '2026',
            name: '2026 Regular Session',
            classification: 'regular',
            startOn: '2025-11-18',
            endOn: '2026-02-27',
            isActive: true,
            raw: { identifier: '2026', start_date: '2026-01-09', end_date: '2026-04-29' },
          },
        ])
        .returning({ id: legislativeSessions.id, identifier: legislativeSessions.identifier });
      const session2026 = singleRow(
        inserted.filter((row) => row.identifier === '2026'),
        'session 2026',
      );
      await testDatabase.db.insert(bills).values(
        [1001, 1002].map((number) => ({
          level: 'state' as const,
          source: 'openstates' as const,
          sourceId: `ocd-bill/m2-12-${number}`,
          sessionId: session2026.id,
          chamber: 'house' as const,
          billType: 'hb',
          number,
          identifier: `HB ${number}`,
          slug: `hb-${number}-2026`,
          title: `Bill ${number}`,
        })),
      );
      return { session2026Id: session2026.id };
    }

    it('inserts 2027 active and demotes 2026, leaving its bills and other rows untouched', async () => {
      const { session2026Id } = await buildPreCutoverDatabase();
      const billsBefore = await testDatabase.db.select().from(bills).orderBy(bills.number);
      const sessionsBefore = await testDatabase.db.select().from(legislativeSessions);
      const before2026 = singleRow(
        sessionsBefore.filter((row) => row.id === session2026Id),
        '2026 before',
      );

      const report = await seedAll(testDatabase.db);

      expect(report.sessions).toEqual({ inserted: 1, updated: 0, unchanged: 2, restored: 0 });
      expect(report.activatedSessions).toEqual([{ level: 'state', identifier: '2027' }]);
      expect(report.sessionActiveFlagsChanged).toBe(1);
      expect(await activeStateIdentifiers()).toEqual(['2027']);

      const sessionsAfter = await testDatabase.db.select().from(legislativeSessions);
      const after2026 = singleRow(
        sessionsAfter.filter((row) => row.id === session2026Id),
        '2026 after',
      );
      expect(after2026).toEqual({ ...before2026, isActive: false, updatedAt: after2026.updatedAt });
      for (const unchanged of sessionsBefore.filter((row) => row.id !== session2026Id)) {
        expect(sessionsAfter.find((row) => row.id === unchanged.id)).toEqual(unchanged);
      }
      expect(sessionsAfter.find((row) => row.identifier === '2027')).toMatchObject({
        level: 'state',
        name: '2027 Regular Session',
        startOn: '2026-11-17',
        endOn: '2027-04-29',
        isActive: true,
      });
      expect(await testDatabase.db.select().from(bills).orderBy(bills.number)).toEqual(billsBefore);
    });

    it('is a no-op on the next re-seed', async () => {
      await buildPreCutoverDatabase();
      await seedAll(testDatabase.db);
      const sessionsBefore = await testDatabase.db.select().from(legislativeSessions);

      const report = await seedAll(testDatabase.db);

      expect(report).toMatchObject({
        sessions: { inserted: 0, updated: 0, unchanged: 3, restored: 0 },
        activatedSessions: [],
        sessionActiveFlagsChanged: 0,
      });
      expect(await testDatabase.db.select().from(legislativeSessions)).toEqual(sessionsBefore);
    });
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

    expect(report.sessions).toEqual({ inserted: 0, updated: 1, unchanged: 2, restored: 0 });
    const restored = singleRow(
      await testDatabase.db.select().from(legislativeSessions).where(stateSession),
      'state session',
    );
    expect(restored).toMatchObject({ startOn: '2025-11-18', endOn: '2026-02-27' });
  });
});
