/**
 * Legislation: sessions, bills, and the bill child collections (actions, versions,
 * sponsorships). Mirrors the "Legislation" section of docs/design/schema.md.
 */
import {
  boolean,
  date,
  index,
  integer,
  jsonb,
  pgTable,
  smallint,
  text,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';
import {
  createdAtColumn,
  removedAtColumn,
  surrogateKeyColumn,
  timestamptzColumn,
  updatedAtColumn,
} from './column-helpers.js';
import { chamberEnum, governmentLevelEnum, sourceSystemEnum } from './enums.js';
import type { BillVersionLink } from './json-types.js';
import { legislators } from './people.js';

/** A Congress or an Indiana legislative session, which bills and votes belong to. */
export const legislativeSessions = pgTable(
  'legislative_sessions',
  {
    id: surrogateKeyColumn(),
    level: governmentLevelEnum('level').notNull(),
    /** Federal: '119'; state: the Open States session identifier, e.g. '2026'. */
    identifier: text('identifier').notNull(),
    /** '119th Congress' | '2026 Regular Session' */
    name: text('name').notNull(),
    /** 'regular' | 'special' */
    classification: text('classification').notNull().default('regular'),
    startOn: date('start_on'),
    endOn: date('end_on'),
    /** Open States marks the current session; discovered at runtime. */
    isActive: boolean('is_active').notNull().default(false),
    sourceUpdatedAt: timestamptzColumn('source_updated_at'),
    /** Includes the Open States bulk download URLs. */
    raw: jsonb('raw'),
    createdAt: createdAtColumn(),
    updatedAt: updatedAtColumn(),
  },
  (table) => [
    unique('legislative_sessions_level_identifier_unique').on(table.level, table.identifier),
  ],
);

export type LegislativeSession = typeof legislativeSessions.$inferSelect;
export type LegislativeSessionInsert = typeof legislativeSessions.$inferInsert;

/**
 * A federal or Indiana bill, upserted by source key; rows from list endpoints await hydration until
 * `detail_fetched_at` is set.
 */
export const bills = pgTable(
  'bills',
  {
    id: surrogateKeyColumn(),
    level: governmentLevelEnum('level').notNull(),
    source: sourceSystemEnum('source').notNull(),
    /** Federal: '119-hr-1234'; state: 'ocd-bill/<uuid>'. */
    sourceId: text('source_id').notNull(),
    sessionId: uuid('session_id')
      .notNull()
      .references(() => legislativeSessions.id),
    /** Chamber of origin. */
    chamber: chamberEnum('chamber').notNull(),
    /** 'hr','s','hjres',... (federal) | 'hb','sb','hjr',... (Indiana). */
    billType: text('bill_type').notNull(),
    number: integer('number').notNull(),
    /** Display form: 'H.R. 1234' | 'HB 1001'. */
    identifier: text('identifier').notNull(),
    /** 'hr-1234-119' | 'hb-1001-2026' */
    slug: text('slug').notNull().unique(),
    title: text('title').notNull(),
    officialTitle: text('official_title'),
    /** Federal CRS policy area; null for Indiana. */
    policyArea: text('policy_area'),
    subjects: text('subjects').array().notNull().default([]),
    introducedOn: date('introduced_on'),
    latestActionOn: date('latest_action_on'),
    latestActionText: text('latest_action_text'),
    /** Normalized later: introduced | in_committee | passed_origin | passed_both | enacted | ... */
    status: text('status'),
    /** 0-100; rubric TBD. */
    significance: smallint('significance'),
    /** 'rule' | 'llm' | 'human' */
    significanceSource: text('significance_source'),
    /** Null = the row came from a list endpoint only and still needs hydration. */
    detailFetchedAt: timestamptzColumn('detail_fetched_at'),
    sourceUrl: text('source_url'),
    sourceUpdatedAt: timestamptzColumn('source_updated_at'),
    raw: jsonb('raw'),
    createdAt: createdAtColumn(),
    updatedAt: updatedAtColumn(),
  },
  (table) => [
    unique('bills_source_source_id_unique').on(table.source, table.sourceId),
    // nullsFirst() matches Postgres's default DESC ordering, so plain `desc` sorts can use it.
    index('bills_session_idx').on(table.sessionId, table.latestActionOn.desc().nullsFirst()),
    index('bills_source_updated_idx').on(table.sourceUpdatedAt),
  ],
);

export type Bill = typeof bills.$inferSelect;
export type BillInsert = typeof bills.$inferInsert;

/** What happened to a bill, in source order. Feeds digest significance rules. */
export const billActions = pgTable(
  'bill_actions',
  {
    id: surrogateKeyColumn(),
    billId: uuid('bill_id')
      .notNull()
      .references(() => bills.id, { onDelete: 'cascade' }),
    /** Source order within the bill. */
    sequence: integer('sequence').notNull(),
    actedOn: date('acted_on').notNull(),
    /** Federal actions sometimes carry a time. */
    actedAt: timestamptzColumn('acted_at'),
    chamber: chamberEnum('chamber'),
    description: text('description').notNull(),
    /** Open States classes ('passage', 'reading-3', ...) or mapped federal actionCode. */
    classification: text('classification').array().notNull().default([]),
    /** Deterministic per source: order, or hash of date + code + text. */
    sourceKey: text('source_key').notNull(),
    raw: jsonb('raw'),
    /** Set when the action vanishes from its bill's set; null = live (design rule 6). */
    removedAt: removedAtColumn(),
  },
  (table) => [
    unique('bill_actions_bill_id_source_key_unique').on(table.billId, table.sourceKey),
    index('bill_actions_date_idx').on(table.actedOn),
  ],
);

export type BillAction = typeof billActions.$inferSelect;
export type BillActionInsert = typeof billActions.$inferInsert;

/**
 * A published text version of a bill, replaced as a set per bill; summaries are generated per
 * version.
 */
export const billVersions = pgTable(
  'bill_versions',
  {
    id: surrogateKeyColumn(),
    billId: uuid('bill_id')
      .notNull()
      .references(() => bills.id, { onDelete: 'cascade' }),
    sequence: integer('sequence').notNull(),
    /** Federal: version code from the BILLS package id ('ih', 'eh', 'enr'); state: note + date. */
    sourceKey: text('source_key').notNull(),
    /** 'Introduced in House' | 'Engrossed House Bill' */
    name: text('name').notNull(),
    publishedOn: date('published_on'),
    links: jsonb('links').$type<ReadonlyArray<BillVersionLink>>().notNull().default([]),
    /** Preferred machine-readable text (GovInfo htm/xml, or PDF). */
    textUrl: text('text_url'),
    /** Fetched on demand for summarization. */
    textContent: text('text_content'),
    textSha256: text('text_sha256'),
    textFetchedAt: timestamptzColumn('text_fetched_at'),
    createdAt: createdAtColumn(),
    updatedAt: updatedAtColumn(),
    /**
     * Set when the version vanishes from its bill's set; null = live (design rule 6). Its
     * summaries stay attached and return with it.
     */
    removedAt: removedAtColumn(),
  },
  (table) => [unique('bill_versions_bill_id_source_key_unique').on(table.billId, table.sourceKey)],
);

export type BillVersion = typeof billVersions.$inferSelect;
export type BillVersionInsert = typeof billVersions.$inferInsert;

/**
 * A sponsorship or cosponsorship of a bill by a legislator (or an unresolved name), replaced as a
 * set per bill.
 */
export const sponsorships = pgTable(
  'sponsorships',
  {
    id: surrogateKeyColumn(),
    billId: uuid('bill_id')
      .notNull()
      .references(() => bills.id, { onDelete: 'cascade' }),
    /** Null when the source gives a name we cannot resolve; `sponsorName` keeps the text. */
    legislatorId: uuid('legislator_id').references(() => legislators.id),
    /** As printed by the source. */
    sponsorName: text('sponsor_name').notNull(),
    /** Federal: 'sponsor' | 'cosponsor'; Indiana: 'author' | 'coauthor' | 'sponsor' | 'cosponsor'. */
    role: text('role').notNull(),
    isPrimary: boolean('is_primary').notNull(),
    /** Indiana roles are chamber-specific. */
    chamber: chamberEnum('chamber'),
    /** Federal cosponsors carry a date; Indiana usually does not. */
    sponsoredOn: date('sponsored_on'),
    withdrawnOn: date('withdrawn_on'),
    isOriginalCosponsor: boolean('is_original_cosponsor'),
    sourceKey: text('source_key').notNull(),
    /** Set when the sponsorship vanishes from its bill's set; null = live (design rule 6). */
    removedAt: removedAtColumn(),
  },
  (table) => [
    unique('sponsorships_bill_id_source_key_unique').on(table.billId, table.sourceKey),
    // nullsFirst() matches Postgres's default DESC ordering, so plain `desc` sorts can use it.
    index('sponsorships_legislator_idx').on(
      table.legislatorId,
      table.sponsoredOn.desc().nullsFirst(),
    ),
  ],
);

export type Sponsorship = typeof sponsorships.$inferSelect;
export type SponsorshipInsert = typeof sponsorships.$inferInsert;
