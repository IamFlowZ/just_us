/**
 * M1-10 acceptance (independent of the implementer's tests): acceptance criterion 1, checked
 * straight against `information_schema` rather than through the Drizzle schema the loaders use, so
 * this test cannot pass merely because the TypeScript schema and the migration agree with each other
 * while both disagree with the design. Derived from kanban/cards/M1-10-soft-deletes.md's amended AC 1
 * and docs/design/M1-10-soft-deletes.md §1.1 (the per-table decision table).
 */
import type pg from 'pg';
import { describe, expect, it } from 'vitest';
import { useTestDatabase } from '../testing/use-test-database.js';

/** The amended acceptance criterion 1: terms is in, legislator_identifiers is out. */
const EXPECTED_REMOVABLE_TABLES: ReadonlySet<string> = new Set([
  'bill_actions',
  'bill_versions',
  'sponsorships',
  'vote_positions',
  'votes',
  'terms',
  'subscriber_districts',
]);

/** Every table docs/design/schema.md declares, removable or not (kept in sync with schema.md). */
const ALL_DESIGNED_TABLES: ReadonlyArray<string> = [
  'legislators',
  'legislator_identifiers',
  'districts',
  'terms',
  'legislative_sessions',
  'bills',
  'bill_actions',
  'bill_versions',
  'sponsorships',
  'votes',
  'vote_positions',
  'summaries',
  'subscribers',
  'subscriber_districts',
  'magic_link_tokens',
  'digest_issues',
  'sends',
  'ingest_runs',
  'page_views_daily',
  'page_view_log_files',
];

interface RemovedAtColumnRow {
  readonly table_name: string;
  readonly data_type: string;
  readonly is_nullable: string;
  readonly column_default: string | null;
}

async function fetchRemovedAtColumns(pool: pg.Pool): Promise<ReadonlyArray<RemovedAtColumnRow>> {
  const result = await pool.query<RemovedAtColumnRow>(
    `select table_name, data_type, is_nullable, column_default
     from information_schema.columns
     where table_schema = 'public' and column_name = 'removed_at'
     order by table_name`,
  );
  return result.rows;
}

describe('AC 1: removed_at exists on exactly the seven amended tables, and nowhere else', () => {
  const testDatabase = useTestDatabase();

  it('every table in the schema is accounted for by the expected list above (keeps this file honest)', async () => {
    const result = await testDatabase.pool.query<{ table_name: string }>(
      `select table_name from information_schema.tables
       where table_schema = 'public' and table_type = 'BASE TABLE'`,
    );
    expect(result.rows.map((row) => row.table_name).toSorted()).toEqual(
      [...ALL_DESIGNED_TABLES].toSorted(),
    );
  });

  it('information_schema reports removed_at on exactly the seven tables the amended AC names', async () => {
    const rows = await fetchRemovedAtColumns(testDatabase.pool);
    const actualTables = new Set(rows.map((row) => row.table_name));
    expect(actualTables).toEqual(EXPECTED_REMOVABLE_TABLES);
  });

  it.each([...EXPECTED_REMOVABLE_TABLES].toSorted())(
    '%s.removed_at is a nullable timestamptz with no default',
    async (tableName) => {
      const rows = await fetchRemovedAtColumns(testDatabase.pool);
      const column = rows.find((row) => row.table_name === tableName);
      expect(column, `expected ${tableName} to have a removed_at column`).toBeDefined();
      expect(column?.data_type).toBe('timestamp with time zone');
      expect(column?.is_nullable).toBe('YES');
      expect(column?.column_default).toBeNull();
    },
  );

  it('legislator_identifiers has no removed_at: dropped by the amendment (global unique(scheme, value) would block reassignment)', async () => {
    const rows = await fetchRemovedAtColumns(testDatabase.pool);
    expect(rows.some((row) => row.table_name === 'legislator_identifiers')).toBe(false);
  });

  it.each(ALL_DESIGNED_TABLES.filter((tableName) => !EXPECTED_REMOVABLE_TABLES.has(tableName)))(
    '%s has no removed_at column',
    async (tableName) => {
      const rows = await fetchRemovedAtColumns(testDatabase.pool);
      expect(rows.some((row) => row.table_name === tableName)).toBe(false);
    },
  );

  it('no index definition mentions removed_at (design §1.1: "Indexes: none")', async () => {
    const result = await testDatabase.pool.query<{ indexdef: string }>(
      `select indexdef from pg_indexes
       where schemaname = 'public' and tablename = any($1)`,
      [[...EXPECTED_REMOVABLE_TABLES]],
    );
    const offenders = result.rows.filter((row) =>
      row.indexdef.toLowerCase().includes('removed_at'),
    );
    expect(offenders).toEqual([]);
  });

  it('unique constraints on the removable tables are unchanged: the natural key is still enforced with no removed_at qualifier', async () => {
    // Design §1.1: "Unique constraints stay as they are, on purpose" — plain constraints, not
    // partial unique indexes scoped to `removed_at is null`, so a restored row keeps its id.
    const result = await testDatabase.pool.query<{ indexdef: string }>(
      `select indexdef from pg_indexes
       where schemaname = 'public' and tablename = 'sponsorships' and indexdef ilike '%unique%'`,
    );
    const naturalKeyIndex = result.rows.find((row) =>
      row.indexdef.includes('(bill_id, source_key)'),
    );
    expect(naturalKeyIndex).toBeDefined();
    expect(naturalKeyIndex?.indexdef.toLowerCase()).not.toContain('where');
  });
});
