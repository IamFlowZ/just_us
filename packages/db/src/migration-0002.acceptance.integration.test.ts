/**
 * M1-08 S1 (tester): migration 0002 is additive only, and exactly what the design says. A database
 * migrated through 0001 and holding `ingest_runs` rows upgrades in place with every row intact and the
 * new column null; the schema difference between the two states is exactly one nullable, default-free
 * `ingest_runs.source_modified_at timestamptz` column; the drizzle snapshots and journal chain.
 * `drizzle-kit generate` zero-diff is checked by hand (see the hand-back), not here.
 */
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import type pg from 'pg';
import { describe, expect, it } from 'vitest';
import { applyMigrations, MIGRATIONS_FOLDER } from './migrations.js';
import { withFreshDatabase } from './testing/fresh-database.js';

const INITIAL = '0000_initial_schema';
const SOFT_DELETES = '0001_soft_deletes';
const SOURCE_MODIFIED_AT = '0002_ingest_runs_source_modified_at';

interface JournalEntry {
  readonly idx: number;
  readonly tag: string;
  readonly when: number;
}

async function readJournal(): Promise<readonly JournalEntry[]> {
  const parsed: unknown = JSON.parse(
    await readFile(join(MIGRATIONS_FOLDER, 'meta', '_journal.json'), 'utf8'),
  );
  if (typeof parsed !== 'object' || parsed === null || !('entries' in parsed)) {
    throw new Error('journal has no entries');
  }
  const entries = parsed.entries;
  if (!Array.isArray(entries)) {
    throw new Error('journal entries is not an array');
  }
  return entries.map((entry: unknown): JournalEntry => {
    if (
      typeof entry !== 'object' ||
      entry === null ||
      !('idx' in entry) ||
      !('tag' in entry) ||
      !('when' in entry) ||
      typeof entry.idx !== 'number' ||
      typeof entry.tag !== 'string' ||
      typeof entry.when !== 'number'
    ) {
      throw new Error(`unexpected journal entry ${JSON.stringify(entry)}`);
    }
    return { idx: entry.idx, tag: entry.tag, when: entry.when };
  });
}

interface TableSnapshot {
  readonly columns: Record<string, unknown>;
}

/** The parts of a drizzle-kit snapshot this test reads. */
interface Snapshot {
  readonly id: string;
  readonly prevId: string;
  readonly tables: Record<string, TableSnapshot>;
  readonly enums: unknown;
  readonly schemas: unknown;
  readonly sequences: unknown;
}

async function readSnapshot(name: string): Promise<Snapshot> {
  const parsed: unknown = JSON.parse(
    await readFile(join(MIGRATIONS_FOLDER, 'meta', `${name}_snapshot.json`), 'utf8'),
  );
  if (
    typeof parsed !== 'object' ||
    parsed === null ||
    !('id' in parsed) ||
    typeof parsed.id !== 'string' ||
    !('prevId' in parsed) ||
    typeof parsed.prevId !== 'string' ||
    !('tables' in parsed) ||
    typeof parsed.tables !== 'object' ||
    parsed.tables === null
  ) {
    throw new Error(`snapshot ${name} has an unexpected shape`);
  }
  return {
    id: parsed.id,
    prevId: parsed.prevId,
    tables: Object.fromEntries(
      Object.entries(parsed.tables).map(([table, definition]): [string, TableSnapshot] => [
        table,
        {
          columns:
            typeof definition === 'object' &&
            definition !== null &&
            'columns' in definition &&
            typeof definition.columns === 'object' &&
            definition.columns !== null
              ? { ...definition.columns }
              : {},
        },
      ]),
    ),
    enums: 'enums' in parsed ? parsed.enums : undefined,
    schemas: 'schemas' in parsed ? parsed.schemas : undefined,
    sequences: 'sequences' in parsed ? parsed.sequences : undefined,
  };
}

describe('migration 0002 on disk', () => {
  it('is the third journal entry, stamped after 0001 so migrated databases still apply it', async () => {
    const journal = await readJournal();
    // Later migrations (M2-11's 0003, M2-04's 0004, …) follow it; the first three are fixed.
    expect(journal.slice(0, 3).map((entry) => [entry.idx, entry.tag])).toEqual([
      [0, INITIAL],
      [1, SOFT_DELETES],
      [2, SOURCE_MODIFIED_AT],
    ]);
    const [first, second, third] = journal;
    expect(first?.when).toBeLessThan(second?.when ?? 0);
    expect(second?.when).toBeLessThan(third?.when ?? 0);
  });

  it('is exactly one additive ALTER TABLE ... ADD COLUMN, nothing destructive, nothing else', async () => {
    const text = await readFile(join(MIGRATIONS_FOLDER, `${SOURCE_MODIFIED_AT}.sql`), 'utf8');
    const statements = text
      .split('--> statement-breakpoint')
      .map((statement) => statement.trim())
      .filter((statement) => statement !== '');
    expect(statements).toEqual([
      'ALTER TABLE "ingest_runs" ADD COLUMN "source_modified_at" timestamp with time zone;',
    ]);
    for (const forbidden of [
      /\bDROP\b/i,
      /\bDELETE\b/i,
      /\bTRUNCATE\b/i,
      /\bUPDATE\b/i,
      /\bINSERT\b/i,
      /\bRENAME\b/i,
      /\bNOT NULL\b/i,
      /\bDEFAULT\b/i,
      /\bCREATE\b/i,
      /ALTER COLUMN/i,
    ]) {
      expect(text, String(forbidden)).not.toMatch(forbidden);
    }
  });

  it('chains the snapshots and differs from 0001 only by the new column', async () => {
    const before = await readSnapshot('0001');
    const after = await readSnapshot('0002');
    expect(after.prevId).toBe(before.id);
    expect(after.id).not.toBe(before.id);

    const ingestRunsAfter = after.tables['public.ingest_runs']?.columns ?? {};
    expect(ingestRunsAfter['source_modified_at']).toEqual({
      name: 'source_modified_at',
      type: 'timestamp with time zone',
      primaryKey: false,
      notNull: false,
    });
    const { source_modified_at: _added, ...ingestRunsWithoutIt } = ingestRunsAfter;
    expect({
      ...after.tables,
      'public.ingest_runs': { columns: ingestRunsWithoutIt },
    }).toEqual(before.tables);
    expect(after.enums).toEqual(before.enums);
    expect(after.schemas).toEqual(before.schemas);
    expect(after.sequences).toEqual(before.sequences);
  });
});

/** Everything about a database's shape a migration could change. */
interface SchemaFingerprint {
  readonly columns: readonly string[];
  readonly indexes: readonly string[];
  readonly constraints: readonly string[];
  readonly enums: readonly string[];
}

async function fingerprint(pool: pg.Pool): Promise<SchemaFingerprint> {
  const text = async (query: string): Promise<readonly string[]> =>
    (await pool.query<{ readonly line: string }>(query)).rows.map((row) => row.line);
  return {
    columns: await text(
      `select table_name || '.' || column_name || ' ' || data_type || ' ' || udt_name || ' null=' ||
              is_nullable || ' default=' || coalesce(column_default, '-') as line
         from information_schema.columns where table_schema = 'public' order by 1`,
    ),
    indexes: await text(
      `select indexname || ' ' || indexdef as line from pg_indexes where schemaname = 'public' order by 1`,
    ),
    constraints: await text(
      `select conrelid::regclass::text || ' ' || conname || ' ' || pg_get_constraintdef(oid) as line
         from pg_constraint where connamespace = 'public'::regnamespace order by 1`,
    ),
    enums: await text(
      `select t.typname || ':' || e.enumlabel as line from pg_enum e
         join pg_type t on t.oid = e.enumtypid order by 1`,
    ),
  };
}

/**
 * A migrations folder holding only the first migrations, by tag: [INITIAL, SOFT_DELETES] is a
 * database as 0001 left it; adding SOURCE_MODIFIED_AT is one as 0002 left it, so later migrations
 * (M2-11's 0003 onward) never blur what 0002 itself changed.
 */
async function folderThrough(tags: readonly string[]): Promise<string> {
  const folder = await mkdtemp(join(tmpdir(), `just-us-migrations-${tags.length}-`));
  await mkdir(join(folder, 'meta'));
  for (const tag of tags) {
    await copyFile(join(MIGRATIONS_FOLDER, `${tag}.sql`), join(folder, `${tag}.sql`));
  }
  const journal = JSON.parse(
    await readFile(join(MIGRATIONS_FOLDER, 'meta', '_journal.json'), 'utf8'),
  ) as { entries: unknown[] };
  await writeFile(
    join(folder, 'meta', '_journal.json'),
    JSON.stringify({ ...journal, entries: journal.entries.slice(0, tags.length) }, null, 2),
  );
  return folder;
}

describe('migration 0002 on a database', () => {
  it('upgrades a database migrated through 0001 in place: one column added, every row intact', async () => {
    const folder = await folderThrough([INITIAL, SOFT_DELETES]);
    const folderWith0002 = await folderThrough([INITIAL, SOFT_DELETES, SOURCE_MODIFIED_AT]);
    try {
      await withFreshDatabase(async ({ handle }) => {
        await migrate(handle.db, { migrationsFolder: folder });
        const before = await fingerprint(handle.pool);
        expect(before.columns.some((line) => line.includes('source_modified_at'))).toBe(false);

        await handle.pool.query(
          `insert into ingest_runs (source, scope, status, started_at, finished_at, since, watermark, counts, error)
           values
             ('senate_gov', 'senate:votes:119-2', 'succeeded', '2026-10-01T12:00:00Z', '2026-10-01T12:05:00Z',
              null, '2026-10-01T03:47:06Z', '{"fetched":256,"inserted":256,"failed":0}', null),
             ('openstates', 'indiana:bills:2026', 'failed', '2026-10-02T00:01:00Z', '2026-10-02T00:02:00Z',
              '2026-09-30T00:00:00Z', null, '{"fetched":0}', 'OPENSTATES_QUOTA_STOP: stopped'),
             ('congress_gov', 'federal:bills:119', 'running', '2026-10-02T01:00:00Z', null, null, null, '{}', null)`,
        );
        const rowsBefore = await handle.pool.query('select * from ingest_runs order by started_at');
        expect(rowsBefore.rowCount).toBe(3);

        await migrate(handle.db, { migrationsFolder: folderWith0002 });

        const after = await fingerprint(handle.pool);
        expect(after.indexes).toEqual(before.indexes);
        expect(after.constraints).toEqual(before.constraints);
        expect(after.enums).toEqual(before.enums);
        const added = after.columns.filter((line) => !before.columns.includes(line));
        const dropped = before.columns.filter((line) => !after.columns.includes(line));
        expect(dropped).toEqual([]);
        expect(added).toEqual([
          'ingest_runs.source_modified_at timestamp with time zone timestamptz null=YES default=-',
        ]);

        const rowsAfter = await handle.pool.query('select * from ingest_runs order by started_at');
        expect(rowsAfter.rowCount).toBe(3);
        for (const [index, row] of rowsAfter.rows.entries()) {
          const { source_modified_at: sourceModifiedAt, ...rest } = row as Record<string, unknown>;
          expect(sourceModifiedAt).toBeNull();
          expect(rest).toEqual(rowsBefore.rows[index]);
        }
      });
    } finally {
      await rm(folder, { recursive: true, force: true });
      await rm(folderWith0002, { recursive: true, force: true });
    }
  }, 60_000);

  it('stores and returns a timestamptz, defaults to null, and re-applying is a no-op', async () => {
    await withFreshDatabase(async ({ handle }) => {
      await applyMigrations(handle);
      await handle.pool.query(
        `insert into ingest_runs (source, scope, status, source_modified_at)
         values ('senate_gov', 'senate:votes:119-2', 'succeeded', '2026-10-01T03:47:06.123Z'),
                ('senate_gov', 'senate:votes:119-1', 'succeeded', null)`,
      );
      await handle.pool.query(
        `insert into ingest_runs (source, scope, status) values ('openstates', 'indiana:people', 'running')`,
      );
      const rows = await handle.pool.query<{ scope: string; iso: string | null }>(
        `select scope, to_char(source_modified_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as iso
           from ingest_runs order by scope`,
      );
      expect(rows.rows).toEqual([
        { scope: 'indiana:people', iso: null },
        { scope: 'senate:votes:119-1', iso: null },
        { scope: 'senate:votes:119-2', iso: '2026-10-01T03:47:06.123Z' },
      ]);

      const applied = async (): Promise<number> =>
        (
          await handle.pool.query<{ count: number }>(
            'select count(*)::int as count from drizzle.__drizzle_migrations',
          )
        ).rows[0]?.count ?? -1;
      // Every committed migration (0003 M2-11, 0004 M2-04 and later ones included), once each.
      const committed = (await readJournal()).length;
      expect(await applied()).toBe(committed);
      await applyMigrations(handle);
      await applyMigrations(handle);
      expect(await applied()).toBe(committed);
    });
  }, 60_000);

  it('adds no index: reads go through ingest_runs_scope_idx', async () => {
    await withFreshDatabase(async ({ handle }) => {
      await applyMigrations(handle);
      const indexes = await handle.pool.query<{ indexdef: string }>(
        `select indexdef from pg_indexes where schemaname = 'public' and tablename = 'ingest_runs'`,
      );
      expect(indexes.rows.map((row) => row.indexdef).join('\n')).not.toContain(
        'source_modified_at',
      );
    });
  }, 30_000);
});
