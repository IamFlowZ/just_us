/**
 * Where each public removable table is filtered with `notRemoved` (design §5, §10.1). The type is
 * derived from the schema: a new public table with `removed_at` fails compilation here until a read
 * accounts for it, and removal-coverage.test.ts checks the keys against the schema at runtime too.
 */
import type { ClassifiedTableName, schema, TABLE_ACCESS } from '@just-us/db';
import type { AnyPgColumn, PgTable } from 'drizzle-orm/pg-core';

type SchemaModule = typeof schema;

/** SQL names of schema tables that have `removed_at`. */
type RemovableTableName = {
  [Key in keyof SchemaModule]: SchemaModule[Key] extends PgTable & {
    readonly removedAt: AnyPgColumn;
  }
    ? SchemaModule[Key]['_']['name']
    : never;
}[keyof SchemaModule];

/** SQL names of tables the web reader role may read. */
type PublicTableName = {
  [Name in ClassifiedTableName]: (typeof TABLE_ACCESS)[Name] extends 'public' ? Name : never;
}[ClassifiedTableName];

/** A public table whose rows can be marked removed: every read over it must filter them. */
export type PublicRemovableTableName = RemovableTableName & PublicTableName;

/** Where one removable table is filtered, and the integration test that removes a row of it. */
export interface RemovalCoverage {
  /** The design §5 statement ids whose join path includes the table (each applies notRemoved). */
  readonly filteredIn: readonly string[];
  /** Integration test file (relative to this folder) and the case that removes a row and expects it hidden. */
  readonly removalTest: { readonly file: string; readonly testName: string };
}

export const REMOVAL_FILTERED_TABLES = {
  terms: {
    filteredIn: ['L2', 'V2'],
    removalTest: {
      file: 'read-legislator-pages.integration.test.ts',
      testName: 'lists live terms only, start_on desc, with district code, name and number',
    },
  },
  sponsorships: {
    filteredIn: ['L3', 'B5'],
    removalTest: {
      file: 'read-bill-pages.integration.test.ts',
      testName:
        'lists live sponsorships with withdrawn kept, removed hidden and unresolved legislator null',
    },
  },
  votes: {
    filteredIn: ['L4', 'B6', 'V1', 'V2'],
    removalTest: {
      file: 'read-vote-pages.integration.test.ts',
      testName: 'returns every live vote in canonical order; the removed vote has no view',
    },
  },
  vote_positions: {
    filteredIn: ['L4', 'V2'],
    removalTest: {
      file: 'read-vote-pages.integration.test.ts',
      testName: 'Indiana vote: live positions only, party from the term, the cross-chamber guard',
    },
  },
  bill_actions: {
    filteredIn: ['B2'],
    removalTest: {
      file: 'read-bill-pages.integration.test.ts',
      testName: 'lists live actions in sequence order, the removed one hidden',
    },
  },
  bill_versions: {
    filteredIn: ['B3', 'B4'],
    removalTest: {
      file: 'read-bill-pages.integration.test.ts',
      testName: 'lists live versions with mapped links, the removed one hidden, never a text_url',
    },
  },
} as const satisfies Record<PublicRemovableTableName, RemovalCoverage>;
