/**
 * Independent conformance check of the migrated database against the approved design
 * (docs/design/schema.md): every table's column set (name, nullability, default), every enum's
 * exact value list, every foreign key's `on delete` behaviour, and every unique/partial index the
 * design calls for. Derived from the design document, not from `packages/db/src/schema/*.ts`.
 *
 * Card M1-02, acceptance criterion: "Every table, enum, index, and constraint in
 * docs/design/schema.md exists (or a documented, justified deviation is listed in the hand-back)."
 *
 * Card M1-10 (docs/design/M1-10-soft-deletes.md §1.1) adds a nullable `removed_at timestamptz`
 * with no default to exactly seven tables; the "column exists but is not in the design" check
 * below proves no other table (legislator_identifiers included) has it.
 *
 * Card M1-09 (A14): the suite reads the catalog once. `beforeAll` connects, takes the
 * test-database lock, migrates, reads six result sets (tables, columns, enum labels, foreign keys,
 * indexes, check constraints), then releases the lock at once. Every case asserts against that
 * in-memory snapshot: no truncation between cases and no query inside a case, so the file no
 * longer holds the shared lock for the length of 74 cases.
 */
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { describeConnectionString } from '../database-admin.js';
import { applyMigrations } from '../migrations.js';
import {
  acquireTestDatabaseLock,
  connectTestDatabase,
  TEST_MIGRATION_LOCK_TIMEOUT_MILLIS,
} from '../testing/test-database.js';

interface ColumnInfo {
  readonly dataType: string;
  readonly udtName: string;
  readonly nullable: boolean;
  readonly columnDefault: string | null;
  readonly maxLength: number | null;
}

interface ExpectedColumn {
  readonly name: string;
  readonly dataType: string;
  readonly udtName?: string;
  readonly nullable: boolean;
  /** The column has no default at all; omit when `defaultExact`/`defaultContains` is set. */
  readonly defaultExact?: string;
  readonly defaultContains?: string;
  readonly maxLength?: number;
}

interface TableSpec {
  readonly table: string;
  readonly columns: ReadonlyArray<ExpectedColumn>;
}

interface ColumnRow {
  readonly table_name: string;
  readonly column_name: string;
  readonly data_type: string;
  readonly udt_name: string;
  readonly is_nullable: string;
  readonly column_default: string | null;
  readonly character_maximum_length: number | null;
}

/** information_schema.columns rows of every public table, grouped by table then column. */
function groupColumnsByTable(
  rows: ReadonlyArray<ColumnRow>,
): ReadonlyMap<string, ReadonlyMap<string, ColumnInfo>> {
  const tableNames = [...new Set(rows.map((row) => row.table_name))];
  return new Map(
    tableNames.map((tableName) => [
      tableName,
      new Map(
        rows
          .filter((row) => row.table_name === tableName)
          .map((row) => [
            row.column_name,
            {
              dataType: row.data_type,
              udtName: row.udt_name,
              nullable: row.is_nullable === 'YES',
              columnDefault: row.column_default,
              maxLength: row.character_maximum_length,
            },
          ]),
      ),
    ]),
  );
}

/** Every mismatch between the design's expected columns and what the database actually has. */
function diffTableColumns(
  tableName: string,
  actual: ReadonlyMap<string, ColumnInfo>,
  expected: ReadonlyArray<ExpectedColumn>,
): ReadonlyArray<string> {
  const problems: string[] = [];
  const expectedNames = new Set(expected.map((column) => column.name));
  for (const actualName of actual.keys()) {
    if (!expectedNames.has(actualName)) {
      problems.push(`${tableName}.${actualName}: column exists but is not in the design`);
    }
  }
  for (const column of expected) {
    const info = actual.get(column.name);
    if (info === undefined) {
      problems.push(`${tableName}.${column.name}: missing (design requires it)`);
      continue;
    }
    if (info.dataType !== column.dataType) {
      problems.push(
        `${tableName}.${column.name}: expected data_type "${column.dataType}", got "${info.dataType}"`,
      );
    }
    if (column.udtName !== undefined && info.udtName !== column.udtName) {
      problems.push(
        `${tableName}.${column.name}: expected udt_name "${column.udtName}", got "${info.udtName}"`,
      );
    }
    if (info.nullable !== column.nullable) {
      problems.push(
        `${tableName}.${column.name}: expected nullable=${column.nullable}, got nullable=${info.nullable}`,
      );
    }
    if (column.maxLength !== undefined && info.maxLength !== column.maxLength) {
      problems.push(
        `${tableName}.${column.name}: expected max length ${column.maxLength}, got ${String(info.maxLength)}`,
      );
    }
    if (column.defaultExact !== undefined) {
      if (info.columnDefault !== column.defaultExact) {
        problems.push(
          `${tableName}.${column.name}: expected default exactly "${column.defaultExact}", got ${JSON.stringify(info.columnDefault)}`,
        );
      }
    } else if (column.defaultContains !== undefined) {
      if (info.columnDefault === null || !info.columnDefault.includes(column.defaultContains)) {
        problems.push(
          `${tableName}.${column.name}: expected default containing "${column.defaultContains}", got ${JSON.stringify(info.columnDefault)}`,
        );
      }
    } else if (info.columnDefault !== null) {
      problems.push(
        `${tableName}.${column.name}: expected no default, got ${JSON.stringify(info.columnDefault)}`,
      );
    }
  }
  return problems;
}

const TABLE_SPECS: ReadonlyArray<TableSpec> = [
  {
    table: 'legislators',
    columns: [
      { name: 'id', dataType: 'uuid', nullable: false, defaultContains: 'gen_random_uuid()' },
      { name: 'level', dataType: 'USER-DEFINED', udtName: 'government_level', nullable: false },
      { name: 'source', dataType: 'USER-DEFINED', udtName: 'source_system', nullable: false },
      { name: 'source_id', dataType: 'text', nullable: false },
      { name: 'slug', dataType: 'text', nullable: false },
      { name: 'display_name', dataType: 'text', nullable: false },
      { name: 'given_name', dataType: 'text', nullable: true },
      { name: 'family_name', dataType: 'text', nullable: true },
      { name: 'party', dataType: 'text', nullable: true },
      { name: 'image_url', dataType: 'text', nullable: true },
      { name: 'website_url', dataType: 'text', nullable: true },
      { name: 'email', dataType: 'text', nullable: true },
      { name: 'is_active', dataType: 'boolean', nullable: false, defaultExact: 'false' },
      { name: 'source_url', dataType: 'text', nullable: true },
      { name: 'source_updated_at', dataType: 'timestamp with time zone', nullable: true },
      { name: 'raw', dataType: 'jsonb', nullable: true },
      {
        name: 'created_at',
        dataType: 'timestamp with time zone',
        nullable: false,
        defaultContains: 'now()',
      },
      {
        name: 'updated_at',
        dataType: 'timestamp with time zone',
        nullable: false,
        defaultContains: 'now()',
      },
    ],
  },
  {
    table: 'legislator_identifiers',
    columns: [
      { name: 'legislator_id', dataType: 'uuid', nullable: false },
      { name: 'scheme', dataType: 'text', nullable: false },
      { name: 'value', dataType: 'text', nullable: false },
    ],
  },
  {
    table: 'districts',
    columns: [
      { name: 'id', dataType: 'uuid', nullable: false, defaultContains: 'gen_random_uuid()' },
      { name: 'level', dataType: 'USER-DEFINED', udtName: 'government_level', nullable: false },
      { name: 'chamber', dataType: 'USER-DEFINED', udtName: 'chamber', nullable: false },
      { name: 'state', dataType: 'character', nullable: false, maxLength: 2 },
      { name: 'number', dataType: 'integer', nullable: true },
      { name: 'code', dataType: 'text', nullable: false },
      { name: 'census_geoid', dataType: 'text', nullable: true },
      { name: 'name', dataType: 'text', nullable: false },
      { name: 'cycle', dataType: 'text', nullable: false, defaultContains: "'2022'" },
      {
        name: 'created_at',
        dataType: 'timestamp with time zone',
        nullable: false,
        defaultContains: 'now()',
      },
      {
        name: 'updated_at',
        dataType: 'timestamp with time zone',
        nullable: false,
        defaultContains: 'now()',
      },
    ],
  },
  {
    table: 'terms',
    columns: [
      { name: 'id', dataType: 'uuid', nullable: false, defaultContains: 'gen_random_uuid()' },
      { name: 'legislator_id', dataType: 'uuid', nullable: false },
      { name: 'district_id', dataType: 'uuid', nullable: false },
      { name: 'chamber', dataType: 'USER-DEFINED', udtName: 'chamber', nullable: false },
      { name: 'party', dataType: 'text', nullable: true },
      { name: 'start_on', dataType: 'date', nullable: false },
      { name: 'end_on', dataType: 'date', nullable: true },
      { name: 'source_ref', dataType: 'text', nullable: true },
      {
        name: 'start_source',
        dataType: 'USER-DEFINED',
        udtName: 'term_date_source',
        nullable: false,
        defaultContains: "'derived'",
      },
      {
        name: 'end_source',
        dataType: 'USER-DEFINED',
        udtName: 'term_date_source',
        nullable: false,
        defaultContains: "'derived'",
      },
      {
        name: 'created_at',
        dataType: 'timestamp with time zone',
        nullable: false,
        defaultContains: 'now()',
      },
      {
        name: 'updated_at',
        dataType: 'timestamp with time zone',
        nullable: false,
        defaultContains: 'now()',
      },
      // Design rule 6 (M1-10): set when the row vanishes from its source or set; null = live.
      { name: 'removed_at', dataType: 'timestamp with time zone', nullable: true },
    ],
  },
  {
    table: 'legislative_sessions',
    columns: [
      { name: 'id', dataType: 'uuid', nullable: false, defaultContains: 'gen_random_uuid()' },
      { name: 'level', dataType: 'USER-DEFINED', udtName: 'government_level', nullable: false },
      { name: 'identifier', dataType: 'text', nullable: false },
      { name: 'name', dataType: 'text', nullable: false },
      { name: 'classification', dataType: 'text', nullable: false, defaultContains: "'regular'" },
      { name: 'start_on', dataType: 'date', nullable: true },
      { name: 'end_on', dataType: 'date', nullable: true },
      { name: 'is_active', dataType: 'boolean', nullable: false, defaultExact: 'false' },
      { name: 'source_updated_at', dataType: 'timestamp with time zone', nullable: true },
      { name: 'raw', dataType: 'jsonb', nullable: true },
      {
        name: 'created_at',
        dataType: 'timestamp with time zone',
        nullable: false,
        defaultContains: 'now()',
      },
      {
        name: 'updated_at',
        dataType: 'timestamp with time zone',
        nullable: false,
        defaultContains: 'now()',
      },
    ],
  },
  {
    table: 'bills',
    columns: [
      { name: 'id', dataType: 'uuid', nullable: false, defaultContains: 'gen_random_uuid()' },
      { name: 'level', dataType: 'USER-DEFINED', udtName: 'government_level', nullable: false },
      { name: 'source', dataType: 'USER-DEFINED', udtName: 'source_system', nullable: false },
      { name: 'source_id', dataType: 'text', nullable: false },
      { name: 'session_id', dataType: 'uuid', nullable: false },
      { name: 'chamber', dataType: 'USER-DEFINED', udtName: 'chamber', nullable: false },
      { name: 'bill_type', dataType: 'text', nullable: false },
      { name: 'number', dataType: 'integer', nullable: false },
      { name: 'identifier', dataType: 'text', nullable: false },
      { name: 'slug', dataType: 'text', nullable: false },
      { name: 'title', dataType: 'text', nullable: false },
      { name: 'official_title', dataType: 'text', nullable: true },
      { name: 'policy_area', dataType: 'text', nullable: true },
      {
        name: 'subjects',
        dataType: 'ARRAY',
        udtName: '_text',
        nullable: false,
        defaultContains: "'{}'",
      },
      { name: 'introduced_on', dataType: 'date', nullable: true },
      { name: 'latest_action_on', dataType: 'date', nullable: true },
      { name: 'latest_action_text', dataType: 'text', nullable: true },
      { name: 'status', dataType: 'text', nullable: true },
      { name: 'significance', dataType: 'smallint', nullable: true },
      { name: 'significance_source', dataType: 'text', nullable: true },
      { name: 'detail_fetched_at', dataType: 'timestamp with time zone', nullable: true },
      { name: 'source_url', dataType: 'text', nullable: true },
      { name: 'source_updated_at', dataType: 'timestamp with time zone', nullable: true },
      { name: 'raw', dataType: 'jsonb', nullable: true },
      {
        name: 'created_at',
        dataType: 'timestamp with time zone',
        nullable: false,
        defaultContains: 'now()',
      },
      {
        name: 'updated_at',
        dataType: 'timestamp with time zone',
        nullable: false,
        defaultContains: 'now()',
      },
    ],
  },
  {
    table: 'bill_actions',
    columns: [
      { name: 'id', dataType: 'uuid', nullable: false, defaultContains: 'gen_random_uuid()' },
      { name: 'bill_id', dataType: 'uuid', nullable: false },
      { name: 'sequence', dataType: 'integer', nullable: false },
      { name: 'acted_on', dataType: 'date', nullable: false },
      { name: 'acted_at', dataType: 'timestamp with time zone', nullable: true },
      { name: 'chamber', dataType: 'USER-DEFINED', udtName: 'chamber', nullable: true },
      { name: 'description', dataType: 'text', nullable: false },
      {
        name: 'classification',
        dataType: 'ARRAY',
        udtName: '_text',
        nullable: false,
        defaultContains: "'{}'",
      },
      { name: 'source_key', dataType: 'text', nullable: false },
      { name: 'raw', dataType: 'jsonb', nullable: true },
      // Design rule 6 (M1-10): set when the row vanishes from its source or set; null = live.
      { name: 'removed_at', dataType: 'timestamp with time zone', nullable: true },
    ],
  },
  {
    table: 'bill_versions',
    columns: [
      { name: 'id', dataType: 'uuid', nullable: false, defaultContains: 'gen_random_uuid()' },
      { name: 'bill_id', dataType: 'uuid', nullable: false },
      { name: 'sequence', dataType: 'integer', nullable: false },
      { name: 'source_key', dataType: 'text', nullable: false },
      { name: 'name', dataType: 'text', nullable: false },
      { name: 'published_on', dataType: 'date', nullable: true },
      { name: 'links', dataType: 'jsonb', nullable: false, defaultContains: "'[]'" },
      { name: 'text_url', dataType: 'text', nullable: true },
      { name: 'text_content', dataType: 'text', nullable: true },
      { name: 'text_sha256', dataType: 'text', nullable: true },
      { name: 'text_fetched_at', dataType: 'timestamp with time zone', nullable: true },
      {
        name: 'created_at',
        dataType: 'timestamp with time zone',
        nullable: false,
        defaultContains: 'now()',
      },
      {
        name: 'updated_at',
        dataType: 'timestamp with time zone',
        nullable: false,
        defaultContains: 'now()',
      },
      // Design rule 6 (M1-10): set when the row vanishes from its source or set; null = live.
      { name: 'removed_at', dataType: 'timestamp with time zone', nullable: true },
    ],
  },
  {
    table: 'sponsorships',
    columns: [
      { name: 'id', dataType: 'uuid', nullable: false, defaultContains: 'gen_random_uuid()' },
      { name: 'bill_id', dataType: 'uuid', nullable: false },
      { name: 'legislator_id', dataType: 'uuid', nullable: true },
      { name: 'sponsor_name', dataType: 'text', nullable: false },
      { name: 'role', dataType: 'text', nullable: false },
      { name: 'is_primary', dataType: 'boolean', nullable: false },
      { name: 'chamber', dataType: 'USER-DEFINED', udtName: 'chamber', nullable: true },
      { name: 'sponsored_on', dataType: 'date', nullable: true },
      { name: 'withdrawn_on', dataType: 'date', nullable: true },
      { name: 'is_original_cosponsor', dataType: 'boolean', nullable: true },
      { name: 'source_key', dataType: 'text', nullable: false },
      // Design rule 6 (M1-10): set when the row vanishes from its source or set; null = live.
      { name: 'removed_at', dataType: 'timestamp with time zone', nullable: true },
    ],
  },
  {
    table: 'votes',
    columns: [
      { name: 'id', dataType: 'uuid', nullable: false, defaultContains: 'gen_random_uuid()' },
      { name: 'level', dataType: 'USER-DEFINED', udtName: 'government_level', nullable: false },
      { name: 'chamber', dataType: 'USER-DEFINED', udtName: 'chamber', nullable: false },
      { name: 'source', dataType: 'USER-DEFINED', udtName: 'source_system', nullable: false },
      { name: 'source_id', dataType: 'text', nullable: false },
      { name: 'session_id', dataType: 'uuid', nullable: false },
      { name: 'bill_id', dataType: 'uuid', nullable: true },
      { name: 'roll_call_number', dataType: 'integer', nullable: true },
      { name: 'congress_session', dataType: 'smallint', nullable: true },
      { name: 'voted_on', dataType: 'date', nullable: false },
      { name: 'voted_at', dataType: 'timestamp with time zone', nullable: true },
      { name: 'question', dataType: 'text', nullable: false },
      { name: 'motion_kind', dataType: 'text', nullable: true },
      { name: 'description', dataType: 'text', nullable: true },
      {
        name: 'motion_classification',
        dataType: 'ARRAY',
        udtName: '_text',
        nullable: false,
        defaultContains: "'{}'",
      },
      { name: 'result', dataType: 'text', nullable: false },
      { name: 'passed', dataType: 'boolean', nullable: true },
      { name: 'majority_requirement', dataType: 'text', nullable: true },
      { name: 'yes_count', dataType: 'integer', nullable: false, defaultExact: '0' },
      { name: 'no_count', dataType: 'integer', nullable: false, defaultExact: '0' },
      { name: 'present_count', dataType: 'integer', nullable: false, defaultExact: '0' },
      { name: 'not_voting_count', dataType: 'integer', nullable: false, defaultExact: '0' },
      { name: 'document_type', dataType: 'text', nullable: true },
      { name: 'document_number', dataType: 'text', nullable: true },
      { name: 'documents', dataType: 'jsonb', nullable: false, defaultContains: "'[]'" },
      { name: 'amendment_number', dataType: 'text', nullable: true },
      { name: 'significance', dataType: 'smallint', nullable: true },
      { name: 'significance_source', dataType: 'text', nullable: true },
      { name: 'source_url', dataType: 'text', nullable: true },
      { name: 'source_updated_at', dataType: 'timestamp with time zone', nullable: true },
      { name: 'content_sha256', dataType: 'text', nullable: true },
      { name: 'raw', dataType: 'jsonb', nullable: true },
      {
        name: 'created_at',
        dataType: 'timestamp with time zone',
        nullable: false,
        defaultContains: 'now()',
      },
      {
        name: 'updated_at',
        dataType: 'timestamp with time zone',
        nullable: false,
        defaultContains: 'now()',
      },
      // Design rule 6 (M1-10): set when the row vanishes from its source or set; null = live.
      { name: 'removed_at', dataType: 'timestamp with time zone', nullable: true },
    ],
  },
  {
    table: 'vote_positions',
    columns: [
      { name: 'id', dataType: 'uuid', nullable: false, defaultContains: 'gen_random_uuid()' },
      { name: 'vote_id', dataType: 'uuid', nullable: false },
      { name: 'legislator_id', dataType: 'uuid', nullable: true },
      { name: 'voter_key', dataType: 'text', nullable: false },
      { name: 'voter_name', dataType: 'text', nullable: false },
      { name: 'option', dataType: 'USER-DEFINED', udtName: 'vote_option', nullable: false },
      { name: 'raw_option', dataType: 'text', nullable: false },
      { name: 'party', dataType: 'text', nullable: true },
      // Design rule 6 (M1-10): set when the row vanishes from its source or set; null = live.
      { name: 'removed_at', dataType: 'timestamp with time zone', nullable: true },
    ],
  },
  {
    table: 'summaries',
    columns: [
      { name: 'id', dataType: 'uuid', nullable: false, defaultContains: 'gen_random_uuid()' },
      { name: 'bill_version_id', dataType: 'uuid', nullable: true },
      { name: 'vote_id', dataType: 'uuid', nullable: true },
      {
        name: 'generator',
        dataType: 'USER-DEFINED',
        udtName: 'summary_generator',
        nullable: false,
      },
      { name: 'headline', dataType: 'text', nullable: false },
      { name: 'body_markdown', dataType: 'text', nullable: false },
      { name: 'structured', dataType: 'jsonb', nullable: false },
      { name: 'schema_version', dataType: 'smallint', nullable: false, defaultExact: '1' },
      { name: 'model', dataType: 'text', nullable: true },
      { name: 'prompt_version', dataType: 'text', nullable: true },
      { name: 'input_sha256', dataType: 'text', nullable: false },
      { name: 'input_tokens', dataType: 'integer', nullable: true },
      { name: 'output_tokens', dataType: 'integer', nullable: true },
      {
        name: 'generated_at',
        dataType: 'timestamp with time zone',
        nullable: false,
        defaultContains: 'now()',
      },
      {
        name: 'review_status',
        dataType: 'USER-DEFINED',
        udtName: 'review_status',
        nullable: false,
        defaultContains: "'unreviewed'",
      },
      { name: 'reviewed_by', dataType: 'text', nullable: true },
      { name: 'reviewed_at', dataType: 'timestamp with time zone', nullable: true },
      { name: 'review_note', dataType: 'text', nullable: true },
      { name: 'supersedes_id', dataType: 'uuid', nullable: true },
      { name: 'is_current', dataType: 'boolean', nullable: false, defaultExact: 'true' },
      {
        name: 'created_at',
        dataType: 'timestamp with time zone',
        nullable: false,
        defaultContains: 'now()',
      },
    ],
  },
  {
    table: 'subscribers',
    columns: [
      { name: 'id', dataType: 'uuid', nullable: false, defaultContains: 'gen_random_uuid()' },
      { name: 'email', dataType: 'text', nullable: false },
      {
        name: 'status',
        dataType: 'USER-DEFINED',
        udtName: 'subscriber_status',
        nullable: false,
        defaultContains: "'pending'",
      },
      { name: 'confirmed_at', dataType: 'timestamp with time zone', nullable: true },
      { name: 'unsubscribed_at', dataType: 'timestamp with time zone', nullable: true },
      { name: 'unsubscribe_token', dataType: 'text', nullable: false },
      { name: 'districts_resolved_at', dataType: 'timestamp with time zone', nullable: true },
      { name: 'district_cycle', dataType: 'text', nullable: true },
      { name: 'geocode_match_type', dataType: 'text', nullable: true },
      { name: 'suppression_reason', dataType: 'text', nullable: true },
      { name: 'suppressed_at', dataType: 'timestamp with time zone', nullable: true },
      {
        name: 'created_at',
        dataType: 'timestamp with time zone',
        nullable: false,
        defaultContains: 'now()',
      },
      {
        name: 'updated_at',
        dataType: 'timestamp with time zone',
        nullable: false,
        defaultContains: 'now()',
      },
    ],
  },
  {
    table: 'subscriber_districts',
    columns: [
      { name: 'subscriber_id', dataType: 'uuid', nullable: false },
      { name: 'district_id', dataType: 'uuid', nullable: false },
      // Design rule 6 (M1-10): set when the row vanishes from its source or set; null = live.
      { name: 'removed_at', dataType: 'timestamp with time zone', nullable: true },
    ],
  },
  {
    table: 'magic_link_tokens',
    columns: [
      { name: 'id', dataType: 'uuid', nullable: false, defaultContains: 'gen_random_uuid()' },
      { name: 'subscriber_id', dataType: 'uuid', nullable: false },
      { name: 'token_hash', dataType: 'text', nullable: false },
      { name: 'purpose', dataType: 'USER-DEFINED', udtName: 'token_purpose', nullable: false },
      { name: 'expires_at', dataType: 'timestamp with time zone', nullable: false },
      { name: 'used_at', dataType: 'timestamp with time zone', nullable: true },
      { name: 'district_ids', dataType: 'ARRAY', nullable: true },
      { name: 'district_cycle', dataType: 'text', nullable: true },
      {
        name: 'created_at',
        dataType: 'timestamp with time zone',
        nullable: false,
        defaultContains: 'now()',
      },
    ],
  },
  {
    table: 'digest_issues',
    columns: [
      { name: 'id', dataType: 'uuid', nullable: false, defaultContains: 'gen_random_uuid()' },
      { name: 'cadence', dataType: 'USER-DEFINED', udtName: 'digest_cadence', nullable: false },
      { name: 'period_start', dataType: 'date', nullable: false },
      { name: 'period_end', dataType: 'date', nullable: false },
      {
        name: 'status',
        dataType: 'USER-DEFINED',
        udtName: 'issue_status',
        nullable: false,
        defaultContains: "'draft'",
      },
      {
        name: 'created_at',
        dataType: 'timestamp with time zone',
        nullable: false,
        defaultContains: 'now()',
      },
      {
        name: 'updated_at',
        dataType: 'timestamp with time zone',
        nullable: false,
        defaultContains: 'now()',
      },
    ],
  },
  {
    table: 'sends',
    columns: [
      { name: 'id', dataType: 'uuid', nullable: false, defaultContains: 'gen_random_uuid()' },
      { name: 'issue_id', dataType: 'uuid', nullable: false },
      { name: 'subscriber_id', dataType: 'uuid', nullable: false },
      {
        name: 'status',
        dataType: 'USER-DEFINED',
        udtName: 'send_status',
        nullable: false,
        defaultContains: "'queued'",
      },
      { name: 'skip_reason', dataType: 'text', nullable: true },
      { name: 'provider', dataType: 'text', nullable: true },
      { name: 'provider_message_id', dataType: 'text', nullable: true },
      { name: 'content_sha256', dataType: 'text', nullable: true },
      {
        name: 'queued_at',
        dataType: 'timestamp with time zone',
        nullable: false,
        defaultContains: 'now()',
      },
      { name: 'claimed_at', dataType: 'timestamp with time zone', nullable: true },
      { name: 'sent_at', dataType: 'timestamp with time zone', nullable: true },
      { name: 'delivered_at', dataType: 'timestamp with time zone', nullable: true },
      { name: 'error', dataType: 'text', nullable: true },
    ],
  },
  {
    table: 'ingest_runs',
    columns: [
      { name: 'id', dataType: 'uuid', nullable: false, defaultContains: 'gen_random_uuid()' },
      { name: 'source', dataType: 'USER-DEFINED', udtName: 'source_system', nullable: false },
      { name: 'scope', dataType: 'text', nullable: false },
      { name: 'since', dataType: 'timestamp with time zone', nullable: true },
      {
        name: 'started_at',
        dataType: 'timestamp with time zone',
        nullable: false,
        defaultContains: 'now()',
      },
      { name: 'finished_at', dataType: 'timestamp with time zone', nullable: true },
      {
        name: 'status',
        dataType: 'USER-DEFINED',
        udtName: 'run_status',
        nullable: false,
        defaultContains: "'running'",
      },
      { name: 'counts', dataType: 'jsonb', nullable: false, defaultContains: "'{}'" },
      { name: 'watermark', dataType: 'timestamp with time zone', nullable: true },
      { name: 'error', dataType: 'text', nullable: true },
      // M1-08 S1: the source's own last-modified instant (senate.gov menu, Open States sessions).
      { name: 'source_modified_at', dataType: 'timestamp with time zone', nullable: true },
    ],
  },
  {
    // M2-25
    table: 'page_views_daily',
    columns: [
      { name: 'day', dataType: 'date', nullable: false },
      { name: 'page_type', dataType: 'text', nullable: false },
      { name: 'page_path', dataType: 'text', nullable: false, defaultContains: "''" },
      { name: 'status_class', dataType: 'text', nullable: false },
      { name: 'referrer_host', dataType: 'text', nullable: false, defaultContains: "''" },
      { name: 'view_count', dataType: 'integer', nullable: false },
    ],
  },
  {
    table: 'page_view_log_files',
    columns: [
      { name: 'file_name', dataType: 'text', nullable: false },
      { name: 'line_count', dataType: 'integer', nullable: false },
      {
        name: 'folded_at',
        dataType: 'timestamp with time zone',
        nullable: false,
        defaultContains: 'now()',
      },
    ],
  },
];

interface EnumSpec {
  readonly name: string;
  readonly values: ReadonlyArray<string>;
}

const ENUM_SPECS: ReadonlyArray<EnumSpec> = [
  { name: 'government_level', values: ['federal', 'state'] },
  { name: 'chamber', values: ['house', 'senate'] },
  {
    name: 'source_system',
    values: [
      'congress_gov',
      'house_clerk',
      'senate_gov',
      'openstates',
      'congress_legislators',
      'census_geocoder',
      'access_log',
      'manual',
    ],
  },
  { name: 'vote_option', values: ['yes', 'no', 'present', 'not_voting', 'excused', 'other'] },
  { name: 'summary_generator', values: ['llm', 'crs', 'lsa', 'human'] },
  {
    name: 'review_status',
    values: ['unreviewed', 'auto_approved', 'pending_review', 'approved', 'rejected'],
  },
  {
    name: 'subscriber_status',
    values: ['pending', 'active', 'unsubscribed', 'bounced', 'complained'],
  },
  { name: 'token_purpose', values: ['confirm', 'manage'] },
  { name: 'digest_cadence', values: ['weekly', 'monthly'] },
  { name: 'issue_status', values: ['draft', 'sending', 'sent', 'skipped'] },
  {
    name: 'send_status',
    values: [
      'queued',
      'sent',
      'delivered',
      'bounced',
      'complained',
      'failed',
      'unknown',
      'skipped',
    ],
  },
  { name: 'run_status', values: ['running', 'succeeded', 'failed'] },
  { name: 'term_date_source', values: ['derived', 'published'] },
];

interface ForeignKeySpec {
  readonly table: string;
  readonly column: string;
  readonly referencedTable: string;
  readonly onDelete: 'cascade' | 'no action';
}

// Every `references` in docs/design/schema.md; `on delete` defaults to "no action" when the
// design's DDL does not write an explicit `on delete` clause.
const FOREIGN_KEY_SPECS: ReadonlyArray<ForeignKeySpec> = [
  {
    table: 'legislator_identifiers',
    column: 'legislator_id',
    referencedTable: 'legislators',
    onDelete: 'cascade',
  },
  { table: 'terms', column: 'legislator_id', referencedTable: 'legislators', onDelete: 'cascade' },
  { table: 'terms', column: 'district_id', referencedTable: 'districts', onDelete: 'no action' },
  {
    table: 'bills',
    column: 'session_id',
    referencedTable: 'legislative_sessions',
    onDelete: 'no action',
  },
  { table: 'bill_actions', column: 'bill_id', referencedTable: 'bills', onDelete: 'cascade' },
  { table: 'bill_versions', column: 'bill_id', referencedTable: 'bills', onDelete: 'cascade' },
  { table: 'sponsorships', column: 'bill_id', referencedTable: 'bills', onDelete: 'cascade' },
  {
    table: 'sponsorships',
    column: 'legislator_id',
    referencedTable: 'legislators',
    onDelete: 'no action',
  },
  {
    table: 'votes',
    column: 'session_id',
    referencedTable: 'legislative_sessions',
    onDelete: 'no action',
  },
  { table: 'votes', column: 'bill_id', referencedTable: 'bills', onDelete: 'no action' },
  { table: 'vote_positions', column: 'vote_id', referencedTable: 'votes', onDelete: 'cascade' },
  {
    table: 'vote_positions',
    column: 'legislator_id',
    referencedTable: 'legislators',
    onDelete: 'no action',
  },
  {
    table: 'summaries',
    column: 'bill_version_id',
    referencedTable: 'bill_versions',
    onDelete: 'cascade',
  },
  { table: 'summaries', column: 'vote_id', referencedTable: 'votes', onDelete: 'cascade' },
  {
    table: 'summaries',
    column: 'supersedes_id',
    referencedTable: 'summaries',
    onDelete: 'no action',
  },
  {
    table: 'subscriber_districts',
    column: 'subscriber_id',
    referencedTable: 'subscribers',
    onDelete: 'cascade',
  },
  {
    table: 'subscriber_districts',
    column: 'district_id',
    referencedTable: 'districts',
    onDelete: 'no action',
  },
  {
    table: 'magic_link_tokens',
    column: 'subscriber_id',
    referencedTable: 'subscribers',
    onDelete: 'cascade',
  },
  { table: 'sends', column: 'issue_id', referencedTable: 'digest_issues', onDelete: 'no action' },
  { table: 'sends', column: 'subscriber_id', referencedTable: 'subscribers', onDelete: 'cascade' },
];

interface ForeignKeyRow {
  readonly table_name: string;
  readonly column_name: string;
  readonly referenced_table: string;
  readonly on_delete: string;
}

const FOREIGN_KEYS_QUERY = `
    select
      conrelid::regclass::text as table_name,
      (select attname from pg_attribute
        where attrelid = pg_constraint.conrelid and attnum = conkey[1]) as column_name,
      confrelid::regclass::text as referenced_table,
      case confdeltype
        when 'c' then 'cascade'
        when 'n' then 'set null'
        when 'd' then 'set default'
        when 'r' then 'restrict'
        else 'no action'
      end as on_delete
    from pg_constraint
    where contype = 'f' and connamespace = 'public'::regnamespace
  `;

interface IndexRow {
  readonly indexname: string;
  readonly indexdef: string;
}

/** Everything the cases assert on, read once in `beforeAll`. */
interface CatalogSnapshot {
  readonly tableNames: ReadonlyArray<string>;
  readonly columnsByTable: ReadonlyMap<string, ReadonlyMap<string, ColumnInfo>>;
  readonly enumTypeNames: ReadonlyArray<string>;
  readonly enumLabelsByType: ReadonlyMap<string, ReadonlyArray<string>>;
  readonly foreignKeys: ReadonlyArray<ForeignKeyRow>;
  readonly indexesByTable: ReadonlyMap<string, ReadonlyArray<IndexRow>>;
  readonly checkConstraintsByTable: ReadonlyMap<string, ReadonlyArray<string>>;
}

/** Groups rows by a key, keeping each group in result order. */
function groupBy<TRow, TValue>(
  rows: ReadonlyArray<TRow>,
  keyOf: (row: TRow) => string,
  projectRow: (row: TRow) => TValue,
): ReadonlyMap<string, ReadonlyArray<TValue>> {
  const keys = [...new Set(rows.map(keyOf))];
  return new Map(
    keys.map((key) => [key, rows.filter((row) => keyOf(row) === key).map(projectRow)] as const),
  );
}

/** The six catalog result sets the suite asserts on. */
async function takeCatalogSnapshot(pool: pg.Pool): Promise<CatalogSnapshot> {
  const tables = await pool.query<{ readonly table_name: string }>(
    `select table_name from information_schema.tables
     where table_schema = 'public' and table_type = 'BASE TABLE' order by 1`,
  );
  const columns = await pool.query<ColumnRow>(
    `select table_name, column_name, data_type, udt_name, is_nullable, column_default,
            character_maximum_length
     from information_schema.columns
     where table_schema = 'public'`,
  );
  // A left join, so an enum type without labels would still be listed (with a null label).
  const enumLabels = await pool.query<{
    readonly typname: string;
    readonly enumlabel: string | null;
  }>(
    `select t.typname, e.enumlabel from pg_type t
     left join pg_enum e on e.enumtypid = t.oid
     where t.typtype = 'e' and t.typnamespace = 'public'::regnamespace
     order by t.typname, e.enumsortorder`,
  );
  const foreignKeys = await pool.query<ForeignKeyRow>(FOREIGN_KEYS_QUERY);
  const indexes = await pool.query<IndexRow & { readonly tablename: string }>(
    `select tablename, indexname, indexdef from pg_indexes where schemaname = 'public'`,
  );
  const checks = await pool.query<{ readonly table_name: string; readonly definition: string }>(
    `select conrelid::regclass::text as table_name, pg_get_constraintdef(oid) as definition
     from pg_constraint where contype = 'c' and connamespace = 'public'::regnamespace`,
  );
  return {
    tableNames: tables.rows.map((row) => row.table_name),
    columnsByTable: groupColumnsByTable(columns.rows),
    enumTypeNames: [...new Set(enumLabels.rows.map((row) => row.typname))],
    enumLabelsByType: groupBy(
      enumLabels.rows.filter((row) => row.enumlabel !== null),
      (row) => row.typname,
      (row) => row.enumlabel ?? '',
    ),
    foreignKeys: foreignKeys.rows,
    indexesByTable: groupBy(
      indexes.rows,
      (row) => row.tablename,
      ({ indexname, indexdef }) => ({ indexname, indexdef }),
    ),
    checkConstraintsByTable: groupBy(
      checks.rows,
      (row) => row.table_name,
      (row) => row.definition,
    ),
  };
}

function findIndex(
  indexes: ReadonlyArray<IndexRow>,
  predicate: (definition: string) => boolean,
): IndexRow | undefined {
  return indexes.find((index) => predicate(index.indexdef));
}

describe('schema conformance (docs/design/schema.md)', () => {
  let catalog: CatalogSnapshot | undefined;

  beforeAll(async () => {
    const testDatabase = await connectTestDatabase();
    try {
      const releaseLock = await acquireTestDatabaseLock(testDatabase.pool, {
        databaseDescription: describeConnectionString(testDatabase.connectionString),
      });
      try {
        await applyMigrations(testDatabase, {
          lockTimeoutMillis: TEST_MIGRATION_LOCK_TIMEOUT_MILLIS,
        });
        catalog = await takeCatalogSnapshot(testDatabase.pool);
      } finally {
        await releaseLock();
      }
    } finally {
      await testDatabase.close();
    }
  });

  afterAll(() => {
    catalog = undefined;
  });

  function snapshot(): CatalogSnapshot {
    if (catalog === undefined) {
      throw new Error('the catalog snapshot is taken in beforeAll');
    }
    return catalog;
  }

  function fetchIndexes(tableName: string): ReadonlyArray<IndexRow> {
    return snapshot().indexesByTable.get(tableName) ?? [];
  }

  it('declares exactly the documented tables', () => {
    expect([...snapshot().tableNames].sort()).toEqual(TABLE_SPECS.map((spec) => spec.table).sort());
  });

  describe('columns', () => {
    it.each(TABLE_SPECS)('$table matches the design column-for-column', ({ table, columns }) => {
      const actual = snapshot().columnsByTable.get(table) ?? new Map<string, ColumnInfo>();
      expect(diffTableColumns(table, actual, columns)).toEqual([]);
    });
  });

  describe('enums', () => {
    it('declares exactly the documented enum types', () => {
      expect([...snapshot().enumTypeNames].sort()).toEqual(
        ENUM_SPECS.map((spec) => spec.name).sort(),
      );
    });

    it.each(ENUM_SPECS)('$name has exactly the documented values, in order', ({ name, values }) => {
      expect(snapshot().enumLabelsByType.get(name) ?? []).toEqual(values);
    });
  });

  describe('foreign keys', () => {
    it('declares exactly the documented foreign keys', () => {
      const foreignKeys = snapshot().foreignKeys;
      const actual = foreignKeys.map((fk) => `${fk.table_name}.${fk.column_name}`).sort();
      const expected = FOREIGN_KEY_SPECS.map((fk) => `${fk.table}.${fk.column}`).sort();
      expect(actual).toEqual(expected);
    });

    it.each(FOREIGN_KEY_SPECS)(
      '$table column $column references $referencedTable on delete $onDelete',
      ({ table, column, referencedTable, onDelete }) => {
        const foreignKeys = snapshot().foreignKeys;
        const match = foreignKeys.find(
          (fk) => fk.table_name === table && fk.column_name === column,
        );
        expect(match, `no foreign key on ${table}.${column}`).toBeDefined();
        expect(match?.referenced_table).toBe(referencedTable);
        expect(match?.on_delete).toBe(onDelete);
      },
    );
  });

  describe('unique constraints and indexes', () => {
    it('legislators: unique (source, source_id) and unique (slug)', () => {
      const indexes = fetchIndexes('legislators');
      expect(
        findIndex(
          indexes,
          (def) => /unique index/i.test(def) && def.includes('(source, source_id)'),
        ),
      ).toBeDefined();
      expect(
        findIndex(indexes, (def) => /unique index/i.test(def) && def.includes('(slug)')),
      ).toBeDefined();
    });

    it('legislator_identifiers: pk (legislator_id, scheme) and unique (scheme, value)', () => {
      const indexes = fetchIndexes('legislator_identifiers');
      expect(
        findIndex(
          indexes,
          (def) => /unique index/i.test(def) && def.includes('(legislator_id, scheme)'),
        ),
      ).toBeDefined();
      expect(
        findIndex(indexes, (def) => /unique index/i.test(def) && def.includes('(scheme, value)')),
      ).toBeDefined();
    });

    it('districts: unique (code, cycle) and unique nulls not distinct (level, chamber, state, number, cycle)', () => {
      const indexes = fetchIndexes('districts');
      expect(
        findIndex(
          indexes,
          (def) =>
            /unique index/i.test(def) &&
            def.includes('(code, cycle)') &&
            !/nulls not distinct/i.test(def),
        ),
      ).toBeDefined();
      expect(
        findIndex(
          indexes,
          (def) =>
            /unique index/i.test(def) &&
            def.includes('(level, chamber, state, number, cycle)') &&
            /nulls not distinct/i.test(def),
        ),
      ).toBeDefined();
    });

    it('terms: unique (legislator_id, district_id, start_on) and a partial index on (district_id) where end_on is null', () => {
      const indexes = fetchIndexes('terms');
      expect(
        findIndex(
          indexes,
          (def) =>
            /unique index/i.test(def) && def.includes('(legislator_id, district_id, start_on)'),
        ),
      ).toBeDefined();
      const currentIndex = findIndex(
        indexes,
        (def) => def.includes('(district_id)') && /where/i.test(def),
      );
      expect(currentIndex).toBeDefined();
      expect(currentIndex?.indexdef).not.toMatch(/unique index/i);
      expect(currentIndex?.indexdef).toMatch(/end_on.*is null/i);
    });

    it('legislative_sessions: unique (level, identifier)', () => {
      const indexes = fetchIndexes('legislative_sessions');
      expect(
        findIndex(
          indexes,
          (def) => /unique index/i.test(def) && def.includes('(level, identifier)'),
        ),
      ).toBeDefined();
    });

    it('bills: unique (source, source_id), unique (slug), and two plain indexes', () => {
      const indexes = fetchIndexes('bills');
      expect(
        findIndex(
          indexes,
          (def) => /unique index/i.test(def) && def.includes('(source, source_id)'),
        ),
      ).toBeDefined();
      expect(
        findIndex(indexes, (def) => /unique index/i.test(def) && def.includes('(slug)')),
      ).toBeDefined();
      expect(
        findIndex(indexes, (def) => /\(session_id, latest_action_on desc/i.test(def)),
      ).toBeDefined();
      expect(findIndex(indexes, (def) => def.includes('(source_updated_at)'))).toBeDefined();
    });

    it('bill_actions: unique (bill_id, source_key) and an index on (acted_on)', () => {
      const indexes = fetchIndexes('bill_actions');
      expect(
        findIndex(
          indexes,
          (def) => /unique index/i.test(def) && def.includes('(bill_id, source_key)'),
        ),
      ).toBeDefined();
      expect(findIndex(indexes, (def) => def.includes('(acted_on)'))).toBeDefined();
    });

    it('bill_versions: unique (bill_id, source_key)', () => {
      const indexes = fetchIndexes('bill_versions');
      expect(
        findIndex(
          indexes,
          (def) => /unique index/i.test(def) && def.includes('(bill_id, source_key)'),
        ),
      ).toBeDefined();
    });

    it('sponsorships: unique (bill_id, source_key) and an index on (legislator_id, sponsored_on desc)', () => {
      const indexes = fetchIndexes('sponsorships');
      expect(
        findIndex(
          indexes,
          (def) => /unique index/i.test(def) && def.includes('(bill_id, source_key)'),
        ),
      ).toBeDefined();
      expect(
        findIndex(indexes, (def) => /\(legislator_id, sponsored_on desc/i.test(def)),
      ).toBeDefined();
    });

    it('votes: unique (source, source_id), an index on (bill_id), and an index on (voted_on desc)', () => {
      const indexes = fetchIndexes('votes');
      expect(
        findIndex(
          indexes,
          (def) => /unique index/i.test(def) && def.includes('(source, source_id)'),
        ),
      ).toBeDefined();
      expect(findIndex(indexes, (def) => def.includes('(bill_id)'))).toBeDefined();
      expect(findIndex(indexes, (def) => /\(voted_on desc/i.test(def))).toBeDefined();
    });

    it('vote_positions: unique (vote_id, voter_key) and an index on (legislator_id, vote_id)', () => {
      const indexes = fetchIndexes('vote_positions');
      expect(
        findIndex(
          indexes,
          (def) => /unique index/i.test(def) && def.includes('(vote_id, voter_key)'),
        ),
      ).toBeDefined();
      expect(findIndex(indexes, (def) => def.includes('(legislator_id, vote_id)'))).toBeDefined();
    });

    it('terms: an open term is always derived-ended (M2-17 check terms_open_end_derived)', () => {
      const definitions = snapshot().checkConstraintsByTable.get('terms') ?? [];
      expect(
        definitions.some((definition) =>
          /end_on IS NOT NULL\) OR \(end_source = 'derived'/.test(definition),
        ),
      ).toBe(true);
    });

    it('summaries: the exactly-one-target check constraint exists', () => {
      const definitions = snapshot().checkConstraintsByTable.get('summaries') ?? [];
      expect(
        definitions.some((definition) =>
          /num_nonnulls\(bill_version_id, vote_id\) = 1/.test(definition),
        ),
      ).toBe(true);
    });

    it('summaries: partial unique cache index scoped to bill versions', () => {
      const indexes = fetchIndexes('summaries');
      const match = findIndex(
        indexes,
        (def) =>
          /unique index/i.test(def) &&
          def.includes('(bill_version_id, model, prompt_version, input_sha256)') &&
          /bill_version_id is not null/i.test(def),
      );
      expect(match).toBeDefined();
    });

    it('summaries: partial unique official-text index (M2-11), one row per (version, generator, text)', () => {
      const indexes = fetchIndexes('summaries');
      const match = findIndex(
        indexes,
        (def) =>
          /unique index/i.test(def) &&
          def.includes('(bill_version_id, generator, input_sha256)') &&
          /model is null/i.test(def) &&
          /bill_version_id is not null/i.test(def),
      );
      expect(match).toBeDefined();
    });

    it('summaries: partial unique "current" index per bill version and per vote', () => {
      const indexes = fetchIndexes('summaries');
      expect(
        findIndex(
          indexes,
          (def) =>
            /unique index/i.test(def) &&
            def.includes('(bill_version_id)') &&
            /is_current/i.test(def) &&
            /bill_version_id is not null/i.test(def),
        ),
      ).toBeDefined();
      expect(
        findIndex(
          indexes,
          (def) =>
            /unique index/i.test(def) &&
            def.includes('(vote_id)') &&
            /is_current/i.test(def) &&
            /vote_id is not null/i.test(def),
        ),
      ).toBeDefined();
    });

    it('summaries: non-unique partial review-queue index', () => {
      const indexes = fetchIndexes('summaries');
      const match = findIndex(
        indexes,
        (def) => def.includes('(review_status, generated_at)') && /pending_review/i.test(def),
      );
      expect(match).toBeDefined();
      expect(match?.indexdef).not.toMatch(/unique index/i);
    });

    it('subscribers: unique functional index on lower(email) and unique unsubscribe_token', () => {
      const indexes = fetchIndexes('subscribers');
      expect(
        findIndex(indexes, (def) => /unique index/i.test(def) && def.includes('(lower(email))')),
      ).toBeDefined();
      expect(
        findIndex(
          indexes,
          (def) => /unique index/i.test(def) && def.includes('(unsubscribe_token)'),
        ),
      ).toBeDefined();
    });

    it('subscriber_districts: primary key (subscriber_id, district_id)', () => {
      const indexes = fetchIndexes('subscriber_districts');
      expect(
        findIndex(
          indexes,
          (def) => /unique index/i.test(def) && def.includes('(subscriber_id, district_id)'),
        ),
      ).toBeDefined();
    });

    it('magic_link_tokens: unique (token_hash)', () => {
      const indexes = fetchIndexes('magic_link_tokens');
      expect(
        findIndex(indexes, (def) => /unique index/i.test(def) && def.includes('(token_hash)')),
      ).toBeDefined();
    });

    it('digest_issues: unique (cadence, period_start)', () => {
      const indexes = fetchIndexes('digest_issues');
      expect(
        findIndex(
          indexes,
          (def) => /unique index/i.test(def) && def.includes('(cadence, period_start)'),
        ),
      ).toBeDefined();
    });

    it('sends: unique (issue_id, subscriber_id) — the never-double-send guarantee', () => {
      const indexes = fetchIndexes('sends');
      expect(
        findIndex(
          indexes,
          (def) => /unique index/i.test(def) && def.includes('(issue_id, subscriber_id)'),
        ),
      ).toBeDefined();
    });

    it('ingest_runs: an index on (scope, started_at desc)', () => {
      const indexes = fetchIndexes('ingest_runs');
      expect(findIndex(indexes, (def) => /\(scope, started_at desc/i.test(def))).toBeDefined();
    });

    it('page_views_daily: the natural key is the primary key, with its three checks (M2-25)', () => {
      expect(
        findIndex(fetchIndexes('page_views_daily'), (def) =>
          def.includes('(day, page_type, page_path, status_class, referrer_host)'),
        )?.indexname,
      ).toBe('page_views_daily_pk');
      const checks = (snapshot().checkConstraintsByTable.get('page_views_daily') ?? []).join('\n');
      expect(checks).toContain("page_path ~ '^(/[a-z0-9/-]*)?$'");
      expect(checks).toContain('status_class');
      expect(checks).toContain('view_count > 0');
    });
  });
});
