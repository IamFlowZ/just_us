/**
 * Page-view counts folded from Caddy's filtered access log (M2-25). Both tables are private: the web
 * role never reads them (TABLE_ACCESS, migration 0006).
 *
 * Exceptions to the schema rules, on purpose: the natural key is the row (no surrogate `id`), and there
 * is no `removed_at` because a count does not vanish from a source.
 */
import { sql } from 'drizzle-orm';
import { check, date, integer, pgTable, primaryKey, text } from 'drizzle-orm/pg-core';
import { timestamptzColumn } from './column-helpers.js';

/** Requests per UTC day, page type, page, status class and referring host. */
export const pageViewsDaily = pgTable(
  'page_views_daily',
  {
    /** UTC calendar day of the requests. */
    day: date('day').notNull(),
    /** PAGE_TYPES in packages/ingest/src/page-views/page-view-key.ts; text, so a new page needs no migration. */
    pageType: text('page_type').notNull(),
    /** Canonical path of a page that existed when it was requested; '' = none. */
    pagePath: text('page_path').notNull().default(''),
    /** '2xx' (304 included) | '3xx' | '4xx' | '5xx' */
    statusClass: text('status_class').notNull(),
    /** Lower-case hostname; '' = none sent, or refused. */
    referrerHost: text('referrer_host').notNull().default(''),
    viewCount: integer('view_count').notNull(),
  },
  (table) => [
    primaryKey({
      name: 'page_views_daily_pk',
      columns: [table.day, table.pageType, table.pagePath, table.statusClass, table.referrerHost],
    }),
    // A second guard behind the parser: no upper case, spaces, punctuation or query.
    check('page_views_daily_path_canonical', sql`${table.pagePath} ~ '^(/[a-z0-9/-]*)?$'`),
    check(
      'page_views_daily_status_class',
      sql`${table.statusClass} in ('2xx', '3xx', '4xx', '5xx')`,
    ),
    check('page_views_daily_count_positive', sql`${table.viewCount} > 0`),
  ],
);

export type PageViewDaily = typeof pageViewsDaily.$inferSelect;
export type PageViewDailyInsert = typeof pageViewsDaily.$inferInsert;

/** The fold's ledger: a file named here has been counted, and is never counted again. */
export const pageViewLogFiles = pgTable('page_view_log_files', {
  /** 'access-2026-12-29T00-00-00.002-time.log' */
  fileName: text('file_name').primaryKey(),
  lineCount: integer('line_count').notNull(),
  foldedAt: timestamptzColumn('folded_at').notNull().defaultNow(),
});

export type PageViewLogFile = typeof pageViewLogFiles.$inferSelect;
export type PageViewLogFileInsert = typeof pageViewLogFiles.$inferInsert;
