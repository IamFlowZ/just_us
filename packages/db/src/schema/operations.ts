/**
 * Operational bookkeeping: one row per ingest run, carrying the `--since` watermark.
 */
import { index, jsonb, pgTable, text } from 'drizzle-orm/pg-core';
import { surrogateKeyColumn, timestamptzColumn } from './column-helpers.js';
import { runStatusEnum, sourceSystemEnum } from './enums.js';
import type { IngestRunCounts } from './json-types.js';

/**
 * One ingest run for a source and scope, with its counts and the next run's `--since` watermark.
 */
export const ingestRuns = pgTable(
  'ingest_runs',
  {
    id: surrogateKeyColumn(),
    source: sourceSystemEnum('source').notNull(),
    /** 'federal:members:119' | 'federal:bills:119' | 'senate:votes:119-2' | 'indiana:bills:2026' */
    scope: text('scope').notNull(),
    /** The --since actually used. */
    since: timestamptzColumn('since'),
    startedAt: timestamptzColumn('started_at').notNull().defaultNow(),
    finishedAt: timestamptzColumn('finished_at'),
    status: runStatusEnum('status').notNull().default('running'),
    counts: jsonb('counts').$type<IngestRunCounts>().notNull().default({}),
    /** Max source_updated_at seen; the next run's default --since. */
    watermark: timestamptzColumn('watermark'),
    error: text('error'),
    /**
     * The source's own last-modified instant for the scope's index document, as this run observed
     * it: the senate.gov vote menu's Last-Modified header ('senate:votes:{c}-{s}'), Open States
     * `jurisdiction.latest_bill_update` ('indiana:sessions'). Null for other scopes and for runs
     * that saw none (a 304, or a menu refused as empty or stale).
     */
    sourceModifiedAt: timestamptzColumn('source_modified_at'),
  },
  (table) => [
    // nullsFirst() matches Postgres's default DESC ordering, so plain `desc` sorts can use it.
    index('ingest_runs_scope_idx').on(table.scope, table.startedAt.desc().nullsFirst()),
  ],
);

export type IngestRun = typeof ingestRuns.$inferSelect;
export type IngestRunInsert = typeof ingestRuns.$inferInsert;
