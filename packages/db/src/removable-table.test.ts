import { getTableName, is } from 'drizzle-orm';
import { alias, getTableConfig, PgDialect, PgTable } from 'drizzle-orm/pg-core';
import { describe, expect, it } from 'vitest';
import {
  isRemovableTable,
  listRemovableTables,
  notRemoved,
  REMOVED_AT_COLUMN_KEY,
} from './removable-table.js';
import * as schema from './schema/index.js';
import { billActions, bills, billVersions, sponsorships } from './schema/legislation.js';
import { legislatorIdentifiers, legislators, terms } from './schema/people.js';
import { magicLinkTokens, sends, subscriberDistricts, subscribers } from './schema/subscribers.js';
import { summaries } from './schema/summaries.js';
import { votePositions, votes } from './schema/votes.js';

const dialect = new PgDialect();

/** `[table name, table]` pairs, so `it.each` can name each case. */
function named<TTable extends Parameters<typeof getTableName>[0]>(
  tables: ReadonlyArray<TTable>,
): ReadonlyArray<readonly [string, TTable]> {
  return tables.map((table) => [getTableName(table), table] as const);
}

describe('listRemovableTables', () => {
  it('returns exactly the seven tables of design rule 6, sorted by table name', () => {
    expect(listRemovableTables().map((table) => getTableName(table))).toEqual([
      'bill_actions',
      'bill_versions',
      'sponsorships',
      'subscriber_districts',
      'terms',
      'vote_positions',
      'votes',
    ]);
  });
});

describe('isRemovableTable', () => {
  it.each(
    named([
      billActions,
      billVersions,
      sponsorships,
      votePositions,
      votes,
      terms,
      subscriberDistricts,
    ]),
  )('is true for %s', (_name, table) => {
    expect(isRemovableTable(table)).toBe(true);
  });

  it.each(
    named([
      legislators,
      bills,
      legislatorIdentifiers,
      summaries,
      subscribers,
      sends,
      magicLinkTokens,
    ]),
  )('is false for %s', (_name, table) => {
    expect(isRemovableTable(table)).toBe(false);
  });

  it('recognizes an aliased removable table', () => {
    expect(isRemovableTable(alias(votes, 'v'))).toBe(true);
  });

  it('names the column by its TypeScript key', () => {
    expect(REMOVED_AT_COLUMN_KEY).toBe('removedAt');
    expect(votes[REMOVED_AT_COLUMN_KEY].name).toBe('removed_at');
  });
});

describe('notRemoved', () => {
  it('renders `<table>.removed_at is null`', () => {
    expect(dialect.sqlToQuery(notRemoved(sponsorships))).toEqual({
      sql: '"sponsorships"."removed_at" is null',
      params: [],
    });
  });

  it('qualifies the column with an alias when given an aliased table', () => {
    expect(dialect.sqlToQuery(notRemoved(alias(votes, 'v'))).sql).toBe('"v"."removed_at" is null');
  });
});

/**
 * Joins on which readers must also apply notRemoved(parent) (design rule 6): a row under a removed
 * parent is hidden. When this list changes, every reader that joins through the new edge must filter
 * the parent.
 */
const REMOVABLE_PARENT_EDGES = [
  'summaries.bill_version_id → bill_versions',
  'summaries.vote_id → votes',
  'vote_positions.vote_id → votes',
] as const;

const SCHEMA_EXPORTS: ReadonlyArray<unknown> = Object.values(schema);
const SCHEMA_TABLES: ReadonlyArray<PgTable> = SCHEMA_EXPORTS.filter((value): value is PgTable =>
  is(value, PgTable),
);

/** Every foreign-key edge of the schema as `child_table.child_column → parent_table`. */
function listForeignKeyEdges(): ReadonlyArray<{
  readonly child: PgTable;
  readonly parent: PgTable;
  readonly rendered: string;
}> {
  return SCHEMA_TABLES.flatMap((child) =>
    getTableConfig(child).foreignKeys.map((foreignKey) => {
      const { columns, foreignTable } = foreignKey.reference();
      const childColumns = columns.map(({ name }) => name).join(', ');
      return {
        child,
        parent: foreignTable,
        rendered: `${getTableName(child)}.${childColumns} → ${getTableName(foreignTable)}`,
      };
    }),
  );
}

describe('the foreign-key edges notRemoved relies on (M1-09 A7c)', () => {
  it('pins every edge whose parent is removable: readers joining through one must filter the parent', () => {
    const removableParentEdges = listForeignKeyEdges()
      .filter(({ parent }) => isRemovableTable(parent))
      .map(({ rendered }) => rendered)
      .sort();

    expect(removableParentEdges).toEqual([...REMOVABLE_PARENT_EDGES].sort());
  });

  it.each([
    ['bill_actions', ['bills']],
    ['bill_versions', ['bills']],
    ['sponsorships', ['bills', 'legislators']],
    ['terms', ['districts', 'legislators']],
    ['subscriber_districts', ['districts', 'subscribers']],
  ] as const)(
    'the parents of %s (%j) are not removable, so its own notRemoved is the only filter',
    (childName, expectedParents) => {
      const parents = listForeignKeyEdges()
        .filter(({ child }) => getTableName(child) === childName)
        .map(({ parent }) => parent);

      expect(parents.map((parent) => getTableName(parent)).sort()).toEqual([...expectedParents]);
      expect(parents.filter((parent) => isRemovableTable(parent))).toEqual([]);
    },
  );
});
