/**
 * Closed vocabularies from docs/design/schema.md, modelled as Postgres enums (design rule 4).
 * Each vocabulary is an `as const` tuple so the same list feeds the enum, the derived TS union,
 * and any zod schema at a boundary. Open vocabularies (party, sponsorship role, action
 * classification) stay `text` and are not listed here.
 */
import { pgEnum } from 'drizzle-orm/pg-core';

export const GOVERNMENT_LEVELS = ['federal', 'state'] as const;
export type GovernmentLevel = (typeof GOVERNMENT_LEVELS)[number];
export const governmentLevelEnum = pgEnum('government_level', GOVERNMENT_LEVELS);

export const CHAMBERS = ['house', 'senate'] as const;
export type Chamber = (typeof CHAMBERS)[number];
export const chamberEnum = pgEnum('chamber', CHAMBERS);

export const SOURCE_SYSTEMS = [
  'congress_gov',
  'house_clerk',
  'senate_gov',
  'openstates',
  'congress_legislators',
  'census_geocoder',
  // Our own web server's filtered access log (M2-25): page views, never legislative data.
  'access_log',
  'manual',
] as const;
export type SourceSystem = (typeof SOURCE_SYSTEMS)[number];
export const sourceSystemEnum = pgEnum('source_system', SOURCE_SYSTEMS);

export const VOTE_OPTIONS = ['yes', 'no', 'present', 'not_voting', 'excused', 'other'] as const;
export type VoteOption = (typeof VOTE_OPTIONS)[number];
export const voteOptionEnum = pgEnum('vote_option', VOTE_OPTIONS);

export const SUMMARY_GENERATORS = ['llm', 'crs', 'lsa', 'human'] as const;
export type SummaryGenerator = (typeof SUMMARY_GENERATORS)[number];
export const summaryGeneratorEnum = pgEnum('summary_generator', SUMMARY_GENERATORS);

export const REVIEW_STATUSES = [
  'unreviewed',
  'auto_approved',
  'pending_review',
  'approved',
  'rejected',
] as const;
export type ReviewStatus = (typeof REVIEW_STATUSES)[number];
export const reviewStatusEnum = pgEnum('review_status', REVIEW_STATUSES);

export const SUBSCRIBER_STATUSES = [
  'pending',
  'active',
  'unsubscribed',
  'bounced',
  'complained',
] as const;
export type SubscriberStatus = (typeof SUBSCRIBER_STATUSES)[number];
export const subscriberStatusEnum = pgEnum('subscriber_status', SUBSCRIBER_STATUSES);

export const TOKEN_PURPOSES = ['confirm', 'manage'] as const;
export type TokenPurpose = (typeof TOKEN_PURPOSES)[number];
export const tokenPurposeEnum = pgEnum('token_purpose', TOKEN_PURPOSES);

export const DIGEST_CADENCES = ['weekly', 'monthly'] as const;
export type DigestCadence = (typeof DIGEST_CADENCES)[number];
export const digestCadenceEnum = pgEnum('digest_cadence', DIGEST_CADENCES);

export const ISSUE_STATUSES = ['draft', 'sending', 'sent', 'skipped'] as const;
export type IssueStatus = (typeof ISSUE_STATUSES)[number];
export const issueStatusEnum = pgEnum('issue_status', ISSUE_STATUSES);

export const SEND_STATUSES = [
  'queued',
  'sent',
  'delivered',
  'bounced',
  'complained',
  'failed',
  // The request left and no answer came back: Postmark may have accepted it. Never sent again (M4-02).
  'unknown',
  'skipped',
] as const;
export type SendStatus = (typeof SEND_STATUSES)[number];
export const sendStatusEnum = pgEnum('send_status', SEND_STATUSES);

export const RUN_STATUSES = ['running', 'succeeded', 'failed'] as const;
export type RunStatus = (typeof RUN_STATUSES)[number];
export const runStatusEnum = pgEnum('run_status', RUN_STATUSES);

/** Who set a term's date: computed by our ingest from what it observed, or stated by a source (M2-17). */
export const TERM_DATE_SOURCES = ['derived', 'published'] as const;
export type TermDateSource = (typeof TERM_DATE_SOURCES)[number];
export const termDateSourceEnum = pgEnum('term_date_source', TERM_DATE_SOURCES);
