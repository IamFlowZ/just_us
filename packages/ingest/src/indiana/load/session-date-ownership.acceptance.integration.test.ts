/**
 * M1-09 A16 (acceptance, tester): who owns `legislative_sessions` dates. The seed's researched dates
 * win; Indiana ingest fills only null dates and never overwrites a seeded one; a re-seed restores the
 * seeded dates. Uses the real recorded jurisdiction, with its dates replaced where a case needs the
 * ingest to disagree with the seed on purpose.
 */
import { legislativeSessions, SEEDED_LEGISLATIVE_SESSIONS, seedAll } from '@just-us/db';
import { useTestDatabase } from '@just-us/db/testing';
import { and, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { mapJurisdictionSessions, type SessionMapping } from '../map/map-sessions.js';
import { recordedJurisdiction } from '../test-support/recorded-fixtures.js';
import { loadSessions } from './load-sessions.js';

const access = useTestDatabase();

const SEEDED_2026 = SEEDED_LEGISLATIVE_SESSIONS.find(
  (session) => session.level === 'state' && session.identifier === '2026',
);

beforeEach(async () => {
  await seedAll(access.db);
});

function mappingWithDates(startOn: string | null, endOn: string | null): SessionMapping {
  const mapping = mapJurisdictionSessions(recordedJurisdiction());
  return {
    ...mapping,
    rows: mapping.rows.map((row) => ({ ...row, startOn, endOn })),
  };
}

async function stored2026(): Promise<{
  readonly startOn: string | null;
  readonly endOn: string | null;
  readonly raw: unknown;
}> {
  const [row] = await access.db
    .select({
      startOn: legislativeSessions.startOn,
      endOn: legislativeSessions.endOn,
      raw: legislativeSessions.raw,
    })
    .from(legislativeSessions)
    .where(and(eq(legislativeSessions.level, 'state'), eq(legislativeSessions.identifier, '2026')));
  if (row === undefined) {
    throw new Error('the 2026 session is seeded');
  }
  return row;
}

async function setStored2026Dates(startOn: string | null, endOn: string | null): Promise<void> {
  await access.db
    .update(legislativeSessions)
    .set({ startOn, endOn })
    .where(and(eq(legislativeSessions.level, 'state'), eq(legislativeSessions.identifier, '2026')));
}

describe('legislative_sessions date ownership (A16)', () => {
  it('the seed supplies dates for 2026 (precondition for every case below)', () => {
    expect(SEEDED_2026?.startOn).toBeTruthy();
    expect(SEEDED_2026?.endOn).toBeTruthy();
  });

  it('an ingest write supplying different dates leaves both seeded dates alone', async () => {
    await loadSessions(access.db, mappingWithDates('1999-01-01', '1999-12-31'));

    const row = await stored2026();
    expect(row.startOn).toBe(SEEDED_2026?.startOn);
    expect(row.endOn).toBe(SEEDED_2026?.endOn);
  });

  it('the same holds when the ingest dates are the real, disagreeing Open States dates', async () => {
    const upstream = mapJurisdictionSessions(recordedJurisdiction()).rows.find(
      (row) => row.identifier === '2026',
    );
    expect(upstream?.startOn).not.toBe(SEEDED_2026?.startOn);

    await loadSessions(access.db, mapJurisdictionSessions(recordedJurisdiction()));

    const row = await stored2026();
    expect(row.startOn).toBe(SEEDED_2026?.startOn);
    expect(row.endOn).toBe(SEEDED_2026?.endOn);
  });

  it('a null start_on is filled from ingest while the seeded end_on stays', async () => {
    await setStored2026Dates(null, SEEDED_2026?.endOn ?? null);

    await loadSessions(access.db, mappingWithDates('2026-01-09', '2026-04-29'));

    const row = await stored2026();
    expect(row.startOn).toBe('2026-01-09');
    expect(row.endOn).toBe(SEEDED_2026?.endOn);
  });

  it('a null end_on is filled from ingest while the seeded start_on stays', async () => {
    await setStored2026Dates(SEEDED_2026?.startOn ?? null, null);

    await loadSessions(access.db, mappingWithDates('2026-01-09', '2026-04-29'));

    const row = await stored2026();
    expect(row.startOn).toBe(SEEDED_2026?.startOn);
    expect(row.endOn).toBe('2026-04-29');
  });

  it('both dates null are both filled', async () => {
    await setStored2026Dates(null, null);

    await loadSessions(access.db, mappingWithDates('2026-01-09', '2026-04-29'));

    const row = await stored2026();
    expect(row.startOn).toBe('2026-01-09');
    expect(row.endOn).toBe('2026-04-29');
  });

  it('an ingest without dates does not null out or change a seeded date', async () => {
    await loadSessions(access.db, mappingWithDates(null, null));

    const row = await stored2026();
    expect(row.startOn).toBe(SEEDED_2026?.startOn);
    expect(row.endOn).toBe(SEEDED_2026?.endOn);
  });

  it('keeps the source’s own session payload in raw even when its dates lose', async () => {
    await loadSessions(access.db, mappingWithDates('1999-01-01', '1999-12-31'));

    const raw = (await stored2026()).raw as { readonly identifier?: string } | null;
    expect(raw).not.toBeNull();
    expect(JSON.stringify(raw)).toContain('2026');
  });

  it('running the ingest twice changes nothing the second time', async () => {
    await loadSessions(access.db, mappingWithDates('1999-01-01', '1999-12-31'));
    const first = await stored2026();
    await loadSessions(access.db, mappingWithDates('1999-01-01', '1999-12-31'));
    expect(await stored2026()).toEqual(first);
  });

  it('a re-seed restores seeded dates that something else overwrote, and a second re-seed is a no-op', async () => {
    await setStored2026Dates('1990-01-01', '1990-12-31');

    await seedAll(access.db);
    const restored = await stored2026();
    expect(restored.startOn).toBe(SEEDED_2026?.startOn);
    expect(restored.endOn).toBe(SEEDED_2026?.endOn);

    const second = await seedAll(access.db);
    expect(second.sessions.updated).toBe(0);
    expect(second.sessions.unchanged).toBe(SEEDED_LEGISLATIVE_SESSIONS.length);
  });

  it('a re-seed after an ingest that filled nulls puts the seeded values back', async () => {
    await setStored2026Dates(null, null);
    await loadSessions(access.db, mappingWithDates('2026-01-09', '2026-04-29'));

    await seedAll(access.db);

    const row = await stored2026();
    expect(row.startOn).toBe(SEEDED_2026?.startOn);
    expect(row.endOn).toBe(SEEDED_2026?.endOn);
  });
});
