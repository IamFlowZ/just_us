import { getTableName, is } from 'drizzle-orm';
import { getTableConfig, PgTable } from 'drizzle-orm/pg-core';
import { describe, expect, it } from 'vitest';
import * as schema from '../schema/index.js';
import { legislatorIdentifiers } from '../schema/people.js';
import { summaries } from '../schema/summaries.js';
import { listSchemaTableNames } from '../testing/test-database.js';
import { selectInsertOnlyPlaceholder } from './conflict-update.js';
import { UPDATED_AT_COLUMN_KEY } from './managed-columns.js';
import { listTableColumns, type TableColumnEntry } from './table-columns.js';
import { listUniqueKeyColumnNames } from './unique-key-columns.js';

/**
 * Every table's primary-key, unique-constraint and unique-index columns, read off the DDL in
 * docs/design/schema.md rather than off the Drizzle schema. Partial unique indexes count (the
 * conservative set), and `lower(email)` names no column.
 */
const EXPECTED_KEY_COLUMNS: Readonly<Record<string, ReadonlyArray<string>>> = {
  legislators: ['id', 'slug', 'source', 'source_id'],
  legislator_identifiers: ['legislator_id', 'scheme', 'value'],
  districts: ['id', 'code', 'cycle', 'level', 'chamber', 'state', 'number'],
  terms: ['id', 'legislator_id', 'district_id', 'start_on'],
  legislative_sessions: ['id', 'level', 'identifier'],
  bills: ['id', 'slug', 'source', 'source_id'],
  bill_actions: ['id', 'bill_id', 'source_key'],
  bill_versions: ['id', 'bill_id', 'source_key'],
  sponsorships: ['id', 'bill_id', 'source_key'],
  votes: ['id', 'source', 'source_id'],
  vote_positions: ['id', 'vote_id', 'voter_key'],
  // M2-11: summaries_official_idx adds generator.
  summaries: [
    'id',
    'bill_version_id',
    'model',
    'prompt_version',
    'input_sha256',
    'generator',
    'vote_id',
  ],
  subscribers: ['id', 'unsubscribe_token'],
  subscriber_districts: ['subscriber_id', 'district_id'],
  magic_link_tokens: ['id', 'token_hash'],
  digest_issues: ['id', 'cadence', 'period_start'],
  sends: ['id', 'issue_id', 'subscriber_id'],
  ingest_runs: ['id'],
  // M2-25: no surrogate id; the natural key is the row.
  page_views_daily: ['day', 'page_type', 'page_path', 'status_class', 'referrer_host'],
  page_view_log_files: ['file_name'],
};

const SCHEMA_EXPORTS: ReadonlyArray<unknown> = Object.values(schema);
const SCHEMA_TABLES: ReadonlyArray<PgTable> = SCHEMA_EXPORTS.filter((value): value is PgTable =>
  is(value, PgTable),
);

function tableNamed(tableName: string): PgTable {
  const table = SCHEMA_TABLES.find((candidate) => getTableName(candidate) === tableName);
  if (table === undefined) {
    throw new Error(`no schema table named ${tableName}`);
  }
  return table;
}

function sorted(names: Iterable<string>): ReadonlyArray<string> {
  return [...names].sort();
}

/** Columns of `table` outside every key, in declaration order. */
function nonKeyColumns(table: PgTable): ReadonlyArray<TableColumnEntry> {
  const keyColumnNames = listUniqueKeyColumnNames(table);
  return listTableColumns(table).filter(({ column }) => !keyColumnNames.has(column.name));
}

describe('listUniqueKeyColumnNames', () => {
  it('has an expectation for every schema table, so a new table fails until it is listed', () => {
    expect(sorted(Object.keys(EXPECTED_KEY_COLUMNS))).toEqual(sorted(listSchemaTableNames()));
  });

  it.each(Object.entries(EXPECTED_KEY_COLUMNS))(
    '%s: the key columns match schema.md',
    (tableName, expected) => {
      expect(sorted(listUniqueKeyColumnNames(tableNamed(tableName)))).toEqual(sorted(expected));
    },
  );

  it('never counts updated_at as a key column, so it is always a safe placeholder', () => {
    for (const table of SCHEMA_TABLES) {
      expect(listUniqueKeyColumnNames(table).has('updated_at'), getTableName(table)).toBe(false);
    }
  });

  it('every table without a non-key column is referenced by no foreign key (so its FOR UPDATE placeholder blocks nothing)', () => {
    const allKeyTables = SCHEMA_TABLES.filter((table) => nonKeyColumns(table).length === 0);
    const referencedTables = new Set(
      SCHEMA_TABLES.flatMap((table) =>
        getTableConfig(table).foreignKeys.map((foreignKey) =>
          getTableName(foreignKey.reference().foreignTable),
        ),
      ),
    );

    expect(allKeyTables.map((table) => getTableName(table))).toEqual(['legislator_identifiers']);
    for (const table of allKeyTables) {
      expect(referencedTables.has(getTableName(table)), getTableName(table)).toBe(false);
    }
  });
});

describe('selectInsertOnlyPlaceholder over the whole schema', () => {
  /** The first column of the table as a one-column conflict target (the choice must not depend on it). */
  function firstColumnTarget(table: PgTable): readonly [TableColumnEntry] {
    const [first] = listTableColumns(table);
    if (first === undefined) {
      throw new Error(`${getTableName(table)} has no columns`);
    }
    return [first];
  }

  const tablesWithUpdatedAt = SCHEMA_TABLES.filter((table) =>
    listTableColumns(table).some(({ key }) => key === UPDATED_AT_COLUMN_KEY),
  );

  it.each(tablesWithUpdatedAt.map((table) => [getTableName(table), table] as const))(
    '%s: updated_at',
    (_tableName, table) => {
      expect(selectInsertOnlyPlaceholder(table, firstColumnTarget(table)).key).toBe(
        UPDATED_AT_COLUMN_KEY,
      );
    },
  );

  it('picks a non-key column on every table that has one', () => {
    for (const table of SCHEMA_TABLES.filter((candidate) => nonKeyColumns(candidate).length > 0)) {
      const placeholder = selectInsertOnlyPlaceholder(table, firstColumnTarget(table));
      expect(
        listUniqueKeyColumnNames(table).has(placeholder.column.name),
        getTableName(table),
      ).toBe(false);
    }
  });

  it('summaries: headline, its first non-key column (generator is a key column since M2-11)', () => {
    expect(selectInsertOnlyPlaceholder(summaries, firstColumnTarget(summaries)).key).toBe(
      'headline',
    );
  });

  it('legislator_identifiers: the first conflict-target column, because every column is a key column', () => {
    const target = listTableColumns(legislatorIdentifiers).filter(({ key }) =>
      ['legislatorId', 'scheme'].includes(key),
    );
    const [legislatorId, scheme] = target;
    if (legislatorId === undefined || scheme === undefined) {
      throw new Error('legislator_identifiers lost a key column');
    }
    expect(selectInsertOnlyPlaceholder(legislatorIdentifiers, [legislatorId, scheme]).key).toBe(
      'legislatorId',
    );
  });
});
