/**
 * Acceptance tests for AC1 ("Sessions upserted from the jurisdiction endpoint with `is_active` and
 * bulk download URLs kept in `raw`") on the loader, plus idempotency (an API load twice yields
 * identical row ids and counts). Uses the real recorded jurisdiction fixture (never the network) and
 * the isolated test database.
 */
import { legislativeSessions, seedAll } from '@just-us/db';
import { useTestDatabase } from '@just-us/db/testing';
import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { mapJurisdictionSessions } from '../map/map-sessions.js';
import { recordedJurisdiction } from '../test-support/recorded-fixtures.js';
import { loadSessions } from './load-sessions.js';

const access = useTestDatabase();

beforeEach(async () => {
  await seedAll(access.db);
});

async function readStateSessions() {
  return access.db
    .select({
      id: legislativeSessions.id,
      identifier: legislativeSessions.identifier,
      name: legislativeSessions.name,
      classification: legislativeSessions.classification,
      startOn: legislativeSessions.startOn,
      endOn: legislativeSessions.endOn,
      isActive: legislativeSessions.isActive,
      raw: legislativeSessions.raw,
    })
    .from(legislativeSessions)
    .where(eq(legislativeSessions.level, 'state'));
}

describe('loadSessions (AC1)', () => {
  it("keeps the seed's researched 2026 dates rather than Open States' own placeholder dates (F7)", async () => {
    const before = await readStateSessions();
    const seeded2026 = before.find((row) => row.identifier === '2026');
    expect(seeded2026?.startOn).toBe('2025-11-18');
    expect(seeded2026?.endOn).toBe('2026-02-27');

    const mapping = mapJurisdictionSessions(recordedJurisdiction());
    // The real jurisdiction disagrees with the seed (2026-01-09 / 2026-04-29 upstream).
    const upstream2026 = mapping.rows.find((row) => row.identifier === '2026');
    expect(upstream2026?.startOn).not.toBe('2025-11-18');

    await loadSessions(access.db, mapping);

    const after = await readStateSessions();
    const stored2026 = after.find((row) => row.identifier === '2026');
    expect(stored2026?.startOn).toBe('2025-11-18');
    expect(stored2026?.endOn).toBe('2026-02-27');
  });

  it('sets is_active on exactly one state row: the real derived active session (2026)', async () => {
    await loadSessions(access.db, mapJurisdictionSessions(recordedJurisdiction()));
    const rows = await readStateSessions();
    const active = rows.filter((row) => row.isActive);
    expect(active).toHaveLength(1);
    expect(active[0]?.identifier).toBe('2026');
  });

  it('keeps the whole session payload, including downloads[], queryable from raw', async () => {
    await loadSessions(access.db, mapJurisdictionSessions(recordedJurisdiction()));
    const rows = await readStateSessions();
    const active = rows.find((row) => row.identifier === '2026');
    const raw = active?.raw as { readonly downloads?: readonly { readonly url: string }[] };
    expect(raw.downloads?.length ?? 0).toBeGreaterThan(0);
  });

  it('inserts every real session identifier discovered upstream, not just the active one', async () => {
    const mapping = mapJurisdictionSessions(recordedJurisdiction());
    await loadSessions(access.db, mapping);
    const rows = await readStateSessions();
    const storedIdentifiers = new Set(rows.map((row) => row.identifier));
    for (const row of mapping.rows) {
      expect(storedIdentifiers.has(row.identifier)).toBe(true);
    }
  });

  it('a second identical load is a no-op: identical ids, identical stored data, no re-flip of is_active', async () => {
    const mapping = mapJurisdictionSessions(recordedJurisdiction());
    const firstOutcome = await loadSessions(access.db, mapping);
    const firstSnapshot = await readStateSessions();

    const secondOutcome = await loadSessions(access.db, mapping);
    const secondSnapshot = await readStateSessions();

    expect(secondOutcome.inserted).toBe(0);
    expect(secondOutcome.updated).toBe(0);
    expect(secondOutcome.restored).toBe(0);
    expect(secondOutcome.activeChanged).toBe(0);
    expect(secondOutcome.datesFilled).toBe(0);
    expect(firstOutcome.sessionIdByIdentifier.get('2026')).toBe(
      secondOutcome.sessionIdByIdentifier.get('2026'),
    );
    // Row-for-row identical: same ids, same values.
    expect(secondSnapshot.sort((a, b) => a.id.localeCompare(b.id))).toEqual(
      firstSnapshot.sort((a, b) => a.id.localeCompare(b.id)),
    );
  });

  it("does not overwrite a session's real name/classification with stale data on re-load, and both are stable", async () => {
    const mapping = mapJurisdictionSessions(recordedJurisdiction());
    await loadSessions(access.db, mapping);
    const first = await readStateSessions();
    await loadSessions(access.db, mapping);
    const second = await readStateSessions();
    const firstByIdentifier = new Map(first.map((row) => [row.identifier, row]));
    for (const row of second) {
      const before = firstByIdentifier.get(row.identifier);
      expect(row.name).toBe(before?.name);
      expect(row.classification).toBe(before?.classification);
    }
  });

  it('never marks a real non-2026 session active', async () => {
    await loadSessions(access.db, mapJurisdictionSessions(recordedJurisdiction()));
    const rows = await readStateSessions();
    for (const row of rows) {
      if (row.identifier !== '2026') {
        expect(row.isActive).toBe(false);
      }
    }
  });

  it("--session defaults to the active session: the mapping's activeIdentifier matches the loaded is_active row", async () => {
    const mapping = mapJurisdictionSessions(recordedJurisdiction());
    const outcome = await loadSessions(access.db, mapping);
    const activeId = outcome.sessionIdByIdentifier.get(mapping.activeIdentifier);
    const rows = await readStateSessions();
    const activeRow = rows.find((row) => row.isActive);
    expect(activeRow?.id).toBe(activeId);
  });
});
