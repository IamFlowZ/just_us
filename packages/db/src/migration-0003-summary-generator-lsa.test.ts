/**
 * M2-11 §3.1: migration `0003_summary_generator_lsa` adds the `lsa` generator and the official-text
 * unique index, nothing else, read straight off disk (no database needed).
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { MIGRATIONS_FOLDER } from './migrations.js';

const MIGRATION_FILE = '0003_summary_generator_lsa.sql';
const EXPECTED_STATEMENTS = [
  `ALTER TYPE "public"."summary_generator" ADD VALUE 'lsa' BEFORE 'human';`,
  'CREATE UNIQUE INDEX "summaries_official_idx" ON "summaries" USING btree ("bill_version_id","generator","input_sha256") WHERE "summaries"."model" is null and "summaries"."bill_version_id" is not null;',
];

function statementsOf(fileName: string): readonly string[] {
  return readFileSync(`${MIGRATIONS_FOLDER}/${fileName}`, 'utf8')
    .split('--> statement-breakpoint')
    .map((statement) => statement.trim())
    .filter((statement) => statement.length > 0);
}

describe(`migration ${MIGRATION_FILE}`, () => {
  it('adds the lsa generator and the official-text index, and nothing else', () => {
    expect(statementsOf(MIGRATION_FILE)).toEqual(EXPECTED_STATEMENTS);
  });

  it('never uses the new enum value in the same migration (ADD VALUE runs inside a transaction)', () => {
    const [, ...afterAddValue] = statementsOf(MIGRATION_FILE);
    for (const statement of afterAddValue) {
      expect(statement).not.toContain("'lsa'");
    }
  });
});
