/**
 * M1-08 S1: migration `0002_ingest_runs_source_modified_at` is one additive statement, a nullable
 * `timestamptz` column without default or index, read straight off disk (no database needed).
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { MIGRATIONS_FOLDER } from './migrations.js';

const MIGRATION_FILE = '0002_ingest_runs_source_modified_at.sql';
const EXPECTED_STATEMENT =
  'ALTER TABLE "ingest_runs" ADD COLUMN "source_modified_at" timestamp with time zone;';

function statementsOf(fileName: string): readonly string[] {
  return readFileSync(`${MIGRATIONS_FOLDER}/${fileName}`, 'utf8')
    .split('--> statement-breakpoint')
    .map((statement) => statement.trim())
    .filter((statement) => statement.length > 0);
}

describe(`migration ${MIGRATION_FILE}`, () => {
  it('adds exactly one nullable column to ingest_runs: no default, no index, no backfill', () => {
    expect(statementsOf(MIGRATION_FILE)).toEqual([EXPECTED_STATEMENT]);
  });
});
