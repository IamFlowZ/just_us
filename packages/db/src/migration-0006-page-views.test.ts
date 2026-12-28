/**
 * M2-25 §1: migration `0006_page_views` adds the `access_log` source, the two private page-view tables
 * and the REVOKE that keeps the web role out of them, read straight off disk.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { MIGRATIONS_FOLDER } from './migrations.js';

const statements = readFileSync(`${MIGRATIONS_FOLDER}/0006_page_views.sql`, 'utf8')
  .split('--> statement-breakpoint')
  .map((statement) =>
    statement
      .replace(/^--.*$/gm, '')
      .replace(/\s+/g, ' ')
      .trim(),
  )
  .filter((statement) => statement.length > 0);

describe('migration 0006_page_views.sql', () => {
  it('adds the enum value, the ledger, the counts table and the REVOKE, and nothing else', () => {
    expect(statements).toEqual([
      `ALTER TYPE "public"."source_system" ADD VALUE 'access_log' BEFORE 'manual';`,
      `CREATE TABLE "page_view_log_files" ( "file_name" text PRIMARY KEY NOT NULL, "line_count" integer NOT NULL, "folded_at" timestamp with time zone DEFAULT now() NOT NULL );`,
      `CREATE TABLE "page_views_daily" ( "day" date NOT NULL, "page_type" text NOT NULL, "page_path" text DEFAULT '' NOT NULL, "status_class" text NOT NULL, "referrer_host" text DEFAULT '' NOT NULL, "view_count" integer NOT NULL, CONSTRAINT "page_views_daily_pk" PRIMARY KEY("day","page_type","page_path","status_class","referrer_host"), CONSTRAINT "page_views_daily_path_canonical" CHECK ("page_views_daily"."page_path" ~ '^(/[a-z0-9/-]*)?$'), CONSTRAINT "page_views_daily_status_class" CHECK ("page_views_daily"."status_class" in ('2xx', '3xx', '4xx', '5xx')), CONSTRAINT "page_views_daily_count_positive" CHECK ("page_views_daily"."view_count" > 0) );`,
      'REVOKE ALL ON page_views_daily, page_view_log_files FROM justus_web_reader;',
    ]);
  });

  it('never uses the new enum value: Postgres refuses it in the transaction that adds it', () => {
    expect(statements.slice(1).join(' ')).not.toContain('access_log');
  });
});
