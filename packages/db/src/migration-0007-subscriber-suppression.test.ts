/** M4-02 §3.1: migration `0007_subscriber_suppression`, read straight off disk. */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { MIGRATIONS_FOLDER } from './migrations.js';

const statements = readFileSync(`${MIGRATIONS_FOLDER}/0007_subscriber_suppression.sql`, 'utf8')
  .split('--> statement-breakpoint')
  .map((statement) =>
    statement
      .replace(/^--.*$/gm, '')
      .replace(/\s+/g, ' ')
      .trim(),
  )
  .filter((statement) => statement.length > 0);

describe('migration 0007_subscriber_suppression.sql', () => {
  it('adds the enum value, five columns, one check, and the writer role with its grants', () => {
    expect(statements).toEqual([
      `ALTER TYPE "public"."send_status" ADD VALUE 'unknown' BEFORE 'skipped';`,
      'ALTER TABLE "magic_link_tokens" ADD COLUMN "district_ids" uuid[];',
      'ALTER TABLE "magic_link_tokens" ADD COLUMN "district_cycle" text;',
      'ALTER TABLE "sends" ADD COLUMN "claimed_at" timestamp with time zone;',
      'ALTER TABLE "subscribers" ADD COLUMN "suppression_reason" text;',
      'ALTER TABLE "subscribers" ADD COLUMN "suppressed_at" timestamp with time zone;',
      expect.stringMatching(
        /^ALTER TABLE "magic_link_tokens" ADD CONSTRAINT "magic_link_tokens_confirm_has_districts" CHECK /,
      ),
      "DO $$ BEGIN IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'justus_subscriber_writer') THEN CREATE ROLE justus_subscriber_writer NOLOGIN; END IF; END $$;",
      'GRANT USAGE ON SCHEMA public TO justus_subscriber_writer;',
      'GRANT SELECT, INSERT, UPDATE ON subscribers, subscriber_districts, magic_link_tokens TO justus_subscriber_writer;',
    ]);
  });

  it('never uses the new enum value: Postgres refuses it in the transaction that adds it', () => {
    expect(statements.slice(1).join(' ')).not.toContain("'unknown'");
  });

  it('puts no password in the migration', () => {
    expect(statements.join(' ')).not.toMatch(/password|\bLOGIN\b/i);
  });
});
