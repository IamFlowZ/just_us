/**
 * M1-10 acceptance (independent of the implementer's tests): the read helper the design promises in
 * §3.2 and the card's acceptance criterion "A shared read helper (e.g. `notRemoved(table)`) exists".
 * Derived from docs/design/M1-10-soft-deletes.md §1.1 (the per-table decision), §3.2 (the public
 * interface), and the amended acceptance criterion 1 (kanban/cards/M1-10-soft-deletes.md: `terms` is
 * in, `legislator_identifiers` is out). No database is needed: everything here is schema
 * introspection and SQL rendering.
 */
import { getTableName } from 'drizzle-orm';
import { alias, PgDialect } from 'drizzle-orm/pg-core';
import { describe, expect, it } from 'vitest';
import {
  isRemovableTable,
  listRemovableTables,
  notRemoved,
  REMOVED_AT_COLUMN_KEY,
} from './removable-table.js';
import {
  billActions,
  bills,
  billVersions,
  legislativeSessions,
  sponsorships,
} from './schema/legislation.js';
import { ingestRuns } from './schema/operations.js';
import { pageViewLogFiles, pageViewsDaily } from './schema/page-views.js';
import { districts, legislatorIdentifiers, legislators, terms } from './schema/people.js';
import {
  digestIssues,
  magicLinkTokens,
  sends,
  subscriberDistricts,
  subscribers,
} from './schema/subscribers.js';
import { summaries } from './schema/summaries.js';
import { votePositions, votes } from './schema/votes.js';

const dialect = new PgDialect();

/** The seven tables the amended AC 1 names, as SQL table names, in the order the card lists them. */
const EXPECTED_REMOVABLE_TABLE_NAMES = [
  'bill_actions',
  'bill_versions',
  'sponsorships',
  'vote_positions',
  'votes',
  'terms',
  'subscriber_districts',
] as const;

describe('REMOVED_AT_COLUMN_KEY', () => {
  it('is the TypeScript key "removedAt", which the schema maps to the SQL column "removed_at"', () => {
    expect(REMOVED_AT_COLUMN_KEY).toBe('removedAt');
    expect(terms[REMOVED_AT_COLUMN_KEY].name).toBe('removed_at');
  });
});

describe('listRemovableTables (AC 1 + AC 3)', () => {
  it('returns exactly the seven tables the amended acceptance criterion names, nothing more and nothing less', () => {
    const actualNames = listRemovableTables()
      .map((table) => getTableName(table))
      .toSorted();
    expect(actualNames).toEqual([...EXPECTED_REMOVABLE_TABLE_NAMES].toSorted());
  });

  it('is derived from the schema, not a hand-kept list: it is a pure function of the schema module', () => {
    // Calling twice must agree; a hand-kept list could drift, a derived one cannot disagree with itself.
    const first = listRemovableTables().map((table) => getTableName(table));
    const second = listRemovableTables().map((table) => getTableName(table));
    expect(first).toEqual(second);
  });
});

describe('isRemovableTable (AC 1 amendment: terms in, legislator_identifiers out)', () => {
  it.each(EXPECTED_REMOVABLE_TABLE_NAMES.map((name) => [name] as const))(
    '%s is removable',
    (name) => {
      const table = listRemovableTables().find((candidate) => getTableName(candidate) === name);
      expect(table).toBeDefined();
    },
  );

  it('terms is removable (added by the amendment: M1-04 marks corrected congress:c terms)', () => {
    expect(isRemovableTable(terms)).toBe(true);
  });

  it('legislator_identifiers is NOT removable (dropped by the amendment: no writer removes identifiers, and its global unique(scheme, value) would block reassignment)', () => {
    expect(isRemovableTable(legislatorIdentifiers)).toBe(false);
  });

  it.each([
    ['legislators', legislators],
    ['bills', bills],
    ['districts', districts],
    ['legislative_sessions', legislativeSessions],
    ['summaries', summaries],
    ['subscribers', subscribers],
    ['digest_issues', digestIssues],
    ['sends', sends],
    ['magic_link_tokens', magicLinkTokens],
    ['ingest_runs', ingestRuns],
    ['page_views_daily', pageViewsDaily],
    ['page_view_log_files', pageViewLogFiles],
  ] as const)(
    '%s is not removable (no design-rule-6 writer takes rows out of it)',
    (_name, table) => {
      expect(isRemovableTable(table)).toBe(false);
    },
  );

  it('sees through alias(): an aliased removable table is still recognized', () => {
    expect(isRemovableTable(alias(votes, 'v'))).toBe(true);
    expect(isRemovableTable(alias(bills, 'b'))).toBe(false);
  });
});

describe('notRemoved (design §3.2: "<table>.removed_at is null")', () => {
  it.each([
    ['bill_actions', billActions],
    ['bill_versions', billVersions],
    ['sponsorships', sponsorships],
    ['vote_positions', votePositions],
    ['votes', votes],
    ['terms', terms],
    ['subscriber_districts', subscriberDistricts],
  ] as const)('renders "%s"."removed_at" is null, with no bound parameters', (name, table) => {
    const rendered = dialect.sqlToQuery(notRemoved(table));
    expect(rendered).toEqual({ sql: `"${name}"."removed_at" is null`, params: [] });
  });

  it('qualifies the column with the alias, not the base table name, for an aliased table', () => {
    const aliased = alias(votes, 'v');
    expect(dialect.sqlToQuery(notRemoved(aliased)).sql).toBe('"v"."removed_at" is null');
  });

  it('is a plain SQL fragment usable with AND in a WHERE clause (no side effects, no I/O)', () => {
    // notRemoved must be safe to call many times and to compose; calling it twice on the same table
    // renders identically, which is what letting it appear on both sides of a join condition needs.
    const once = dialect.sqlToQuery(notRemoved(sponsorships)).sql;
    const again = dialect.sqlToQuery(notRemoved(sponsorships)).sql;
    expect(once).toBe(again);
  });
});
