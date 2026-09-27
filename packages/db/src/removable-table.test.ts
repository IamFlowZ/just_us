import { getTableName } from 'drizzle-orm';
import { alias, PgDialect } from 'drizzle-orm/pg-core';
import { describe, expect, it } from 'vitest';
import {
  isRemovableTable,
  listRemovableTables,
  notRemoved,
  REMOVED_AT_COLUMN_KEY,
} from './removable-table.js';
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
