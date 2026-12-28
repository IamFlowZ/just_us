/**
 * Subscribers and delivery. Privacy by schema (design rule 6): subscribers link to district
 * rows; there is no column for address, ZIP, coordinates, or IP, and none may be added without
 * its own card and consent copy.
 */
import { sql } from 'drizzle-orm';
import {
  check,
  date,
  pgTable,
  primaryKey,
  text,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import {
  createdAtColumn,
  removedAtColumn,
  surrogateKeyColumn,
  timestamptzColumn,
  updatedAtColumn,
} from './column-helpers.js';
import {
  digestCadenceEnum,
  issueStatusEnum,
  sendStatusEnum,
  subscriberStatusEnum,
  tokenPurposeEnum,
} from './enums.js';
import { districts } from './people.js';

/** An email subscriber; the schema holds resolved districts only, never an address. */
export const subscribers = pgTable(
  'subscribers',
  {
    id: surrogateKeyColumn(),
    email: text('email').notNull(),
    status: subscriberStatusEnum('status').notNull().default('pending'),
    confirmedAt: timestamptzColumn('confirmed_at'),
    unsubscribedAt: timestamptzColumn('unsubscribed_at'),
    /** Random; for RFC 8058 one-click unsubscribe. */
    unsubscribeToken: text('unsubscribe_token').notNull().unique(),
    districtsResolvedAt: timestamptzColumn('districts_resolved_at'),
    /** Which map the resolution used; a mismatch means asking to re-enter the address. */
    districtCycle: text('district_cycle'),
    /** 'exact' | 'non_exact': a quality signal, not a location. */
    geocodeMatchType: text('geocode_match_type'),
    /**
     * Postmark's word for why it stopped delivering ('HardBounce', 'SpamComplaint',
     * 'ManualSuppression', …); null when nothing at Postmark stopped it (M4-02).
     */
    suppressionReason: text('suppression_reason'),
    /**
     * When that happened, by Postmark's clock. With no reason: when the recipient lifted the last one, so
     * that a late retry of the unsubscribe before it can be told from a new one.
     */
    suppressedAt: timestamptzColumn('suppressed_at'),
    createdAt: createdAtColumn(),
    updatedAt: updatedAtColumn(),
  },
  (table) => [uniqueIndex('subscribers_email_idx').on(sql`lower(${table.email})`)],
);

export type Subscriber = typeof subscribers.$inferSelect;
export type SubscriberInsert = typeof subscribers.$inferInsert;

/**
 * Resolved representation, never the address. Exactly four rows per Indiana subscriber:
 * US House district, US Senate (statewide), state senate district, state house district.
 */
export const subscriberDistricts = pgTable(
  'subscriber_districts',
  {
    subscriberId: uuid('subscriber_id')
      .notNull()
      .references(() => subscribers.id, { onDelete: 'cascade' }),
    districtId: uuid('district_id')
      .notNull()
      .references(() => districts.id),
    /**
     * Set when the subscriber re-enters an address that no longer resolves to this district; null
     * = live (design rule 6). Only the district is kept, never the address.
     */
    removedAt: removedAtColumn(),
  },
  (table) => [primaryKey({ columns: [table.subscriberId, table.districtId] })],
);

export type SubscriberDistrict = typeof subscriberDistricts.$inferSelect;
export type SubscriberDistrictInsert = typeof subscriberDistricts.$inferInsert;

/** `districts` rows of one Indiana subscriber: both US senators share one district. */
export const DISTRICTS_PER_SUBSCRIBER = 4;

/** A hashed, expiring magic-link token that confirms or manages a subscription. */
export const magicLinkTokens = pgTable(
  'magic_link_tokens',
  {
    id: surrogateKeyColumn(),
    subscriberId: uuid('subscriber_id')
      .notNull()
      .references(() => subscribers.id, { onDelete: 'cascade' }),
    /** sha256 of the token; the token itself exists only in the email. */
    tokenHash: text('token_hash').notNull().unique(),
    purpose: tokenPurposeEnum('purpose').notNull(),
    expiresAt: timestamptzColumn('expires_at').notNull(),
    usedAt: timestamptzColumn('used_at'),
    /** What confirming subscribes to: exactly four districts.id values for 'confirm' (M4-01). */
    districtIds: uuid('district_ids').array(),
    /** The map cycle of those districts. */
    districtCycle: text('district_cycle'),
    createdAt: createdAtColumn(),
  },
  (table) => [
    // cardinality(NULL) is NULL and a CHECK passes on NULL, hence the explicit IS NOT NULL.
    check(
      'magic_link_tokens_confirm_has_districts',
      sql`${table.purpose} <> 'confirm' or (${table.districtIds} is not null and cardinality(${table.districtIds}) = ${sql.raw(String(DISTRICTS_PER_SUBSCRIBER))} and ${table.districtCycle} is not null)`,
    ),
  ],
);

export type MagicLinkToken = typeof magicLinkTokens.$inferSelect;
export type MagicLinkTokenInsert = typeof magicLinkTokens.$inferInsert;

/** One weekly or monthly digest edition, unique per cadence and period start. */
export const digestIssues = pgTable(
  'digest_issues',
  {
    id: surrogateKeyColumn(),
    cadence: digestCadenceEnum('cadence').notNull(),
    periodStart: date('period_start').notNull(),
    periodEnd: date('period_end').notNull(),
    status: issueStatusEnum('status').notNull().default('draft'),
    createdAt: createdAtColumn(),
    updatedAt: updatedAtColumn(),
  },
  (table) => [
    unique('digest_issues_cadence_period_start_unique').on(table.cadence, table.periodStart),
  ],
);

export type DigestIssue = typeof digestIssues.$inferSelect;
export type DigestIssueInsert = typeof digestIssues.$inferInsert;

/** One digest issue sent to one subscriber; the unique pair is the never-double-send guarantee. */
export const sends = pgTable(
  'sends',
  {
    id: surrogateKeyColumn(),
    issueId: uuid('issue_id')
      .notNull()
      .references(() => digestIssues.id),
    subscriberId: uuid('subscriber_id')
      .notNull()
      .references(() => subscribers.id, { onDelete: 'cascade' }),
    status: sendStatusEnum('status').notNull().default('queued'),
    /** 'nothing_significant' | 'not_active' | ... */
    skipReason: text('skip_reason'),
    /** 'postmark' | 'resend' */
    provider: text('provider'),
    providerMessageId: text('provider_message_id'),
    contentSha256: text('content_sha256'),
    queuedAt: timestamptzColumn('queued_at').notNull().defaultNow(),
    /** When a run last took the row to send it. Set on every `unknown` row: the reconcile waits from here. */
    claimedAt: timestamptzColumn('claimed_at'),
    sentAt: timestamptzColumn('sent_at'),
    deliveredAt: timestamptzColumn('delivered_at'),
    error: text('error'),
  },
  // The never-double-send guarantee.
  (table) => [unique('sends_issue_id_subscriber_id_unique').on(table.issueId, table.subscriberId)],
);

export type Send = typeof sends.$inferSelect;
export type SendInsert = typeof sends.$inferInsert;
