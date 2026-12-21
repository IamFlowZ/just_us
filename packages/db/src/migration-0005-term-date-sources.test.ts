/**
 * M2-17 §3.1: migration `0005_term_date_sources` adds the `term_date_source` enum, the two `terms`
 * columns (not null, default 'derived') and the open-end check, nothing else, read straight off disk.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { MIGRATIONS_FOLDER } from './migrations.js';

const MIGRATION_FILE = '0005_term_date_sources.sql';
const EXPECTED_STATEMENTS = [
  `CREATE TYPE "public"."term_date_source" AS ENUM('derived', 'published');`,
  `ALTER TABLE "terms" ADD COLUMN "start_source" "term_date_source" DEFAULT 'derived' NOT NULL;`,
  `ALTER TABLE "terms" ADD COLUMN "end_source" "term_date_source" DEFAULT 'derived' NOT NULL;`,
  `ALTER TABLE "terms" ADD CONSTRAINT "terms_open_end_derived" CHECK ("terms"."end_on" is not null or "terms"."end_source" = 'derived');`,
];

function statementsOf(fileName: string): readonly string[] {
  return readFileSync(`${MIGRATIONS_FOLDER}/${fileName}`, 'utf8')
    .split('--> statement-breakpoint')
    .map((statement) => statement.trim())
    .filter((statement) => statement.length > 0);
}

describe(`migration ${MIGRATION_FILE}`, () => {
  it('adds the enum, the two not-null derived-default columns and the check, and nothing else', () => {
    expect(statementsOf(MIGRATION_FILE)).toEqual(EXPECTED_STATEMENTS);
  });
});
