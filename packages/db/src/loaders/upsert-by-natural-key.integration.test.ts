import { and, eq, getTableColumns, sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import type { Database, DatabaseExecutor } from '../client.js';
import { DuplicateKeyInBatchError, InvalidLoaderArgumentError } from '../errors.js';
import { type LegislativeSessionInsert, legislativeSessions } from '../schema/legislation.js';
import { legislatorIdentifiers, legislators } from '../schema/people.js';
import { runWritersBehindLocks } from '../testing/lock-contention.js';
import { singleRow } from '../testing/rows.js';
import { resolveTestDatabaseConnectionString } from '../testing/test-database.js';
import { useTestDatabase } from '../testing/use-test-database.js';
import { upsertByNaturalKey } from './upsert-by-natural-key.js';

/** The columns a session list owns; `is_active`, `source_updated_at`, and `raw` belong to ingest. */
const SESSION_LIST_COLUMNS = ['name', 'classification', 'startOn', 'endOn'] as const;

function session(identifier: string, name: string): LegislativeSessionInsert {
  return {
    level: 'state',
    identifier,
    name,
    classification: 'regular',
    startOn: `${identifier}-01-05`,
    endOn: `${identifier}-03-14`,
  };
}

describe('upsertByNaturalKey', () => {
  const testDatabase = useTestDatabase();

  function upsertSessions(rows: ReadonlyArray<LegislativeSessionInsert>) {
    return upsertByNaturalKey(testDatabase.db, legislativeSessions, rows, {
      conflictTarget: [legislativeSessions.level, legislativeSessions.identifier],
      managedColumns: SESSION_LIST_COLUMNS,
      maxRowsPerStatement: 2,
    });
  }

  /** The stored row plus its version: xmin changes whenever Postgres writes a new row version. */
  async function storedSession(identifier: string) {
    return singleRow(
      await testDatabase.db
        .select({ ...getTableColumns(legislativeSessions), xmin: sql<string>`xmin::text` })
        .from(legislativeSessions)
        .where(eq(legislativeSessions.identifier, identifier)),
      `session ${identifier}`,
    );
  }

  it('counts inserted, updated, and unchanged rows, writing only managed columns that changed', async () => {
    const first = await upsertSessions([
      session('2025', '2025 Regular Session'),
      session('2026', '2026 Regular Session'),
      session('2027', '2027 Regular Session'),
    ]);
    // Ingest owns these columns; the loader must never reset them.
    const sourceUpdatedAt = new Date('2026-09-01T00:00:00.000Z');
    await testDatabase.db
      .update(legislativeSessions)
      .set({ isActive: true, sourceUpdatedAt, raw: { downloads: ['2026.zip'] } })
      .where(eq(legislativeSessions.identifier, '2026'));
    const untouched = await storedSession('2025');
    const activeBefore = await storedSession('2026');

    const second = await upsertSessions([
      session('2025', '2025 Regular Session'),
      session('2026', '2026 Regular Session (renamed)'),
      session('2027', '2027 Regular Session'),
      session('2028', '2028 Regular Session'),
    ]);

    expect(first).toEqual({ inserted: 3, updated: 0, unchanged: 0, restored: 0 });
    expect(second).toEqual({ inserted: 1, updated: 1, unchanged: 2, restored: 0 });
    expect(await storedSession('2025')).toEqual(untouched);
    const active = await storedSession('2026');
    expect(active).toMatchObject({
      id: activeBefore.id,
      name: '2026 Regular Session (renamed)',
      isActive: true,
      sourceUpdatedAt,
      raw: { downloads: ['2026.zip'] },
    });
    // A new row version proves the rewrite; updated_at ordering would flake when the server's
    // clock steps backwards.
    expect(active.xmin).not.toBe(activeBefore.xmin);
  });

  it('works on a table without an id, e.g. legislator_identifiers on (legislator_id, scheme)', async () => {
    const { id: legislatorId } = singleRow(
      await testDatabase.db
        .insert(legislators)
        .values({
          level: 'federal',
          source: 'congress_gov',
          sourceId: 'Y000064',
          slug: 'todd-young',
          displayName: 'Todd Young',
        })
        .returning({ id: legislators.id }),
      'legislator',
    );
    const upsertIdentifier = (scheme: string, value: string) =>
      upsertByNaturalKey(
        testDatabase.db,
        legislatorIdentifiers,
        [{ legislatorId, scheme, value }],
        {
          conflictTarget: [legislatorIdentifiers.legislatorId, legislatorIdentifiers.scheme],
          managedColumns: ['value'],
        },
      );

    expect(await upsertIdentifier('bioguide', 'Y000064')).toEqual({
      inserted: 1,
      updated: 0,
      unchanged: 0,
      restored: 0,
    });
    expect(await upsertIdentifier('bioguide', 'Y000064')).toEqual({
      inserted: 0,
      updated: 0,
      unchanged: 1,
      restored: 0,
    });
    expect(await upsertIdentifier('lis', 'S391')).toEqual({
      inserted: 1,
      updated: 0,
      unchanged: 0,
      restored: 0,
    });
    expect(await upsertIdentifier('lis', 'S392')).toEqual({
      inserted: 0,
      updated: 1,
      unchanged: 0,
      restored: 0,
    });
    const lis = singleRow(
      await testDatabase.db
        .select()
        .from(legislatorIdentifiers)
        .where(
          and(
            eq(legislatorIdentifiers.legislatorId, legislatorId),
            eq(legislatorIdentifiers.scheme, 'lis'),
          ),
        ),
      'lis identifier',
    );
    expect(lis.value).toBe('S392');
  });

  it('validates the batch before writing anything', async () => {
    const { level: _level, ...withoutLevel } = session('2026', '2026 Regular Session');
    // The insert type requires the key; a row assembled at runtime could still lack it.
    const missingKey = withoutLevel as LegislativeSessionInsert;
    const { endOn: _endOn, ...withoutEndOn } = session('2027', '2027 Regular Session');

    await expect(upsertSessions([missingKey])).rejects.toThrow(
      /Row 0 for "legislative_sessions" has no value for natural-key column "level"/,
    );
    await expect(
      upsertSessions([session('2026', 'first'), session('2026', 'second')]),
    ).rejects.toThrow(DuplicateKeyInBatchError);
    await expect(upsertSessions([session('2026', 'first'), withoutEndOn])).rejects.toThrow(
      InvalidLoaderArgumentError,
    );
    await expect(testDatabase.db.select().from(legislativeSessions)).resolves.toEqual([]);
  });

  it('two calls lined up behind locked rows, with keys in opposite orders, queue instead of deadlocking', async () => {
    await upsertSessions([session('2025', 'Seeded'), session('2026', 'Seeded')]);
    const lockSession = (identifier: string) => (transaction: DatabaseExecutor) =>
      transaction
        .select({ id: legislativeSessions.id })
        .from(legislativeSessions)
        .where(eq(legislativeSessions.identifier, identifier))
        .for('update');
    const upsertAs = (writer: string, identifiers: ReadonlyArray<string>) => (database: Database) =>
      upsertByNaturalKey(
        database,
        legislativeSessions,
        identifiers.map((identifier) => session(identifier, `Written by ${writer}`)),
        {
          conflictTarget: [legislativeSessions.level, legislativeSessions.identifier],
          managedColumns: SESSION_LIST_COLUMNS,
        },
      );

    // 2025 is released first, then 2026. Written in caller order, A would take 2025 and queue
    // behind B for 2026, then B would take 2026 and wait for 2025: a deadlock on every run.
    const results = await runWritersBehindLocks({
      connectionString: resolveTestDatabaseConnectionString(),
      lockStages: [lockSession('2025'), lockSession('2026')],
      writers: [upsertAs('A', ['2025', '2026']), upsertAs('B', ['2026', '2025'])],
    });

    expect(results).toEqual([
      { inserted: 0, updated: 2, unchanged: 0, restored: 0 },
      { inserted: 0, updated: 2, unchanged: 0, restored: 0 },
    ]);
    // Whichever call wrote second waited for the first to commit and overwrote both rows.
    const stored = await testDatabase.db
      .select({ identifier: legislativeSessions.identifier, name: legislativeSessions.name })
      .from(legislativeSessions)
      .orderBy(legislativeSessions.identifier);
    expect(
      ['A', 'B'].map((writer) => [
        { identifier: '2025', name: `Written by ${writer}` },
        { identifier: '2026', name: `Written by ${writer}` },
      ]),
    ).toContainEqual(stored);
  });
});
