import { legislativeSessions, seedAll } from '@just-us/db';
import { useTestDatabase } from '@just-us/db/testing';
import { and, asc, eq, sql } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import type { OpenStatesJurisdictionDto } from '../client/dtos.js';
import { mapJurisdictionSessions } from '../map/map-sessions.js';
import { recordedJurisdiction } from '../test-support/recorded-fixtures.js';
import { loadSessions } from './load-sessions.js';

describe('loadSessions', () => {
  const database = useTestDatabase();

  beforeEach(async () => {
    await seedAll(database.db);
  });

  async function stateSessions() {
    return database.db
      .select()
      .from(legislativeSessions)
      .where(eq(legislativeSessions.level, 'state'))
      .orderBy(asc(legislativeSessions.identifier));
  }

  it('upserts every session keeping the seeded 2026 dates, one active, downloads queryable in raw; a re-run keeps every id', async () => {
    const mapping = mapJurisdictionSessions(recordedJurisdiction());
    expect(await loadSessions(database.db, mapping)).toMatchObject({
      inserted: 19,
      datesFilled: 0,
    });
    const rows = await stateSessions();
    // The recorded 20 plus the seeded 2027, which the recording predates.
    expect(rows).toHaveLength(21);
    // Ingest owns is_active: while upstream does not list 2027, it re-activates 2026 (M2-12).
    expect(rows.filter((row) => row.isActive).map((row) => row.identifier)).toEqual(['2026']);
    expect(rows.find((row) => row.identifier === '2026')).toMatchObject({
      startOn: '2025-11-18',
      endOn: '2026-02-27',
      classification: 'regular',
    });
    expect(rows.find((row) => row.identifier === '2025')).toMatchObject({
      startOn: '2025-01-09',
      endOn: '2025-04-29',
      isActive: false,
    });
    const downloads = await database.db.execute<{ url: string }>(
      sql`select download->>'url' as url from legislative_sessions, jsonb_array_elements(raw->'downloads') as download where identifier = '2026' and download->>'data_type' = 'csv'`,
    );
    expect(downloads.rows.map((row) => row.url)).toEqual([
      'https://data.openstates.org/csv/latest/IN_2026_csv_6NbxAowVmkzOZ0o9AzbUby.zip',
    ]);

    const again = await loadSessions(database.db, mapping);
    expect(again).toMatchObject({ inserted: 0, updated: 0, activeChanged: 0, datesFilled: 0 });
    expect(again.sessionIdByIdentifier.get('2026')).toBe(
      rows.find((row) => row.identifier === '2026')?.id,
    );
    expect((await stateSessions()).map((row) => row.id)).toEqual(rows.map((row) => row.id));
  });

  it('moves the active flag to a later session (synthetic 2027 added) and fills a stored null date without overwriting stored ones', async () => {
    const recorded = recordedJurisdiction();
    await loadSessions(database.db, mapJurisdictionSessions(recorded));
    await database.db
      .update(legislativeSessions)
      .set({ startOn: null })
      .where(
        and(eq(legislativeSessions.level, 'state'), eq(legislativeSessions.identifier, '2025')),
      );
    const with2027: OpenStatesJurisdictionDto = {
      ...recorded,
      legislative_sessions: [
        ...recorded.legislative_sessions,
        {
          identifier: '2027',
          name: '2027 Regular Session',
          classification: 'primary',
          start_date: '2027-01-06',
          end_date: '2027-04-29',
          downloads: [],
        },
      ],
    };
    // The seeded 2027 (demoted by the first load) gains its raw and the active flag back; 2026
    // flips off. Its seeded dates win over Open States' (design M1-09 §4.10).
    expect(await loadSessions(database.db, mapJurisdictionSessions(with2027))).toMatchObject({
      inserted: 0,
      updated: 1,
      activeChanged: 2,
      datesFilled: 1,
    });
    const rows = await stateSessions();
    expect(rows.filter((row) => row.isActive).map((row) => row.identifier)).toEqual(['2027']);
    expect(rows.find((row) => row.identifier === '2027')).toMatchObject({
      startOn: '2026-11-17',
      endOn: '2027-04-29',
    });
    expect(rows.find((row) => row.identifier === '2025')?.startOn).toBe('2025-01-09');
    expect(rows.find((row) => row.identifier === '2026')?.startOn).toBe('2025-11-18');
  });
});
