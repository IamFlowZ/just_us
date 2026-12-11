/**
 * Plain-English summaries of a bill version or a vote. Rows are immutable: human edits create a
 * new row pointing at the old one via `supersedes_id` and flip `is_current`.
 */
import { sql } from 'drizzle-orm';
import {
  type AnyPgColumn,
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  smallint,
  text,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { createdAtColumn, surrogateKeyColumn, timestamptzColumn } from './column-helpers.js';
import { reviewStatusEnum, summaryGeneratorEnum } from './enums.js';
import { billVersions } from './legislation.js';
import { votes } from './votes.js';

/** An immutable plain-English summary of exactly one bill version or vote, cached by input hash. */
export const summaries = pgTable(
  'summaries',
  {
    id: surrogateKeyColumn(),
    billVersionId: uuid('bill_version_id').references(() => billVersions.id, {
      onDelete: 'cascade',
    }),
    voteId: uuid('vote_id').references(() => votes.id, { onDelete: 'cascade' }),
    /**
     * llm | crs (Congressional Research Service text) | lsa (Indiana Legislative Services Agency
     * digest) | human
     */
    generator: summaryGeneratorEnum('generator').notNull(),
    headline: text('headline').notNull(),
    /** Rendered plain-English summary. */
    bodyMarkdown: text('body_markdown').notNull(),
    /** The model's structured output (effects, who is affected, ...). */
    structured: jsonb('structured').notNull(),
    schemaVersion: smallint('schema_version').notNull().default(1),
    /** e.g. 'claude-sonnet-5' */
    model: text('model'),
    /** Git-tracked prompt template version. */
    promptVersion: text('prompt_version'),
    /** hash(prompt_version + source text): the cache key. */
    inputSha256: text('input_sha256').notNull(),
    inputTokens: integer('input_tokens'),
    outputTokens: integer('output_tokens'),
    generatedAt: timestamptzColumn('generated_at').notNull().defaultNow(),
    reviewStatus: reviewStatusEnum('review_status').notNull().default('unreviewed'),
    reviewedBy: text('reviewed_by'),
    reviewedAt: timestamptzColumn('reviewed_at'),
    reviewNote: text('review_note'),
    /** Human edits create a new row pointing at the one it replaces. */
    supersedesId: uuid('supersedes_id').references((): AnyPgColumn => summaries.id),
    isCurrent: boolean('is_current').notNull().default(true),
    createdAt: createdAtColumn(),
  },
  (table) => [
    // A summary is about exactly one thing: a bill version or a vote.
    check(
      'summaries_exactly_one_target_check',
      sql`num_nonnulls(${table.billVersionId}, ${table.voteId}) = 1`,
    ),
    // Generate once: same input + same prompt + same model = same row.
    uniqueIndex('summaries_cache_idx')
      .on(table.billVersionId, table.model, table.promptVersion, table.inputSha256)
      .where(sql`${table.billVersionId} is not null`),
    // Official text (crs, lsa): one row per (version, generator, text). The cache index above does
    // not constrain these rows because their model and prompt version are null (nulls are distinct).
    uniqueIndex('summaries_official_idx')
      .on(table.billVersionId, table.generator, table.inputSha256)
      .where(sql`${table.model} is null and ${table.billVersionId} is not null`),
    uniqueIndex('summaries_current_bv_idx')
      .on(table.billVersionId)
      .where(sql`${table.isCurrent} and ${table.billVersionId} is not null`),
    uniqueIndex('summaries_current_vote_idx')
      .on(table.voteId)
      .where(sql`${table.isCurrent} and ${table.voteId} is not null`),
    index('summaries_review_queue_idx')
      .on(table.reviewStatus, table.generatedAt)
      .where(sql`${table.reviewStatus} = 'pending_review'`),
  ],
);

export type Summary = typeof summaries.$inferSelect;
export type SummaryInsert = typeof summaries.$inferInsert;
