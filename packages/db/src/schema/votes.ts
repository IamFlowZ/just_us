/**
 * Roll-call votes and per-legislator positions. Mirrors the "Votes" section of
 * docs/design/schema.md.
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
import { chamberEnum, governmentLevelEnum, sourceSystemEnum, voteOptionEnum } from './enums.js';
import type { VoteDocument } from './json-types.js';
import { bills, legislativeSessions } from './legislation.js';
import { legislators } from './people.js';

/**
 * A floor roll-call vote; `bill_id` is null for nominations, cloture, and other votes about no
 * bill.
 */
export const votes = pgTable(
  'votes',
  {
    id: surrogateKeyColumn(),
    level: governmentLevelEnum('level').notNull(),
    chamber: chamberEnum('chamber').notNull(),
    /** congress_gov | house_clerk | senate_gov | openstates */
    source: sourceSystemEnum('source').notNull(),
    /** House '119-2-123' | Senate '119-2-00123' | 'ocd-vote/<uuid>' */
    sourceId: text('source_id').notNull(),
    sessionId: uuid('session_id')
      .notNull()
      .references(() => legislativeSessions.id),
    /** Null is legitimate: nominations, cloture, motions, amendments. */
    billId: uuid('bill_id').references(() => bills.id),
    rollCallNumber: integer('roll_call_number'),
    /** Federal session within the Congress: 1 | 2. */
    congressSession: smallint('congress_session'),
    votedOn: date('voted_on').notNull(),
    votedAt: timestamptzColumn('voted_at'),
    /** Source wording: 'On Passage' | 'On the Cloture Motion' | 'HB 1065 - Niemeyer - 3rd Reading' */
    question: text('question').notNull(),
    /** Normalized: passage | amendment | cloture | concurrence | nomination | procedural | other */
    motionKind: text('motion_kind'),
    description: text('description'),
    motionClassification: text('motion_classification').array().notNull().default([]),
    /** Source wording: 'Passed', 'Agreed to', 'Confirmed', ... */
    result: text('result').notNull(),
    passed: boolean('passed'),
    /** '1/2', '3/5', 'constitutional majority' */
    majorityRequirement: text('majority_requirement'),
    yesCount: integer('yes_count').notNull().default(0),
    noCount: integer('no_count').notNull().default(0),
    presentCount: integer('present_count').notNull().default(0),
    notVotingCount: integer('not_voting_count').notNull().default(0),
    /** Primary document: 'S.', 'H.R.', 'PN', 'S.J.Res.' ... */
    documentType: text('document_type'),
    documentNumber: text('document_number'),
    /** All documents; Senate en bloc votes carry dozens. */
    documents: jsonb('documents').$type<ReadonlyArray<VoteDocument>>().notNull().default([]),
    /** Amendment votes: the bill is in amendment_to_document_number. */
    amendmentNumber: text('amendment_number'),
    significance: smallint('significance'),
    significanceSource: text('significance_source'),
    sourceUrl: text('source_url'),
    /** Senate modify_date lags the vote by weeks; see research. */
    sourceUpdatedAt: timestamptzColumn('source_updated_at'),
    /** Hash of the source document; cheap change detection. */
    contentSha256: text('content_sha256'),
    raw: jsonb('raw'),
    createdAt: createdAtColumn(),
    updatedAt: updatedAtColumn(),
    /**
     * Set when the vote vanishes from its source (e.g. from an Indiana bill's vote set); null =
     * live (design rule 6). Its positions are left as they are and return with it.
     */
    removedAt: removedAtColumn(),
  },
  (table) => [
    unique('votes_source_source_id_unique').on(table.source, table.sourceId),
    index('votes_bill_idx').on(table.billId),
    // nullsFirst() matches Postgres's default DESC ordering, so `order by voted_on desc` can use it.
    index('votes_date_idx').on(table.votedOn.desc().nullsFirst()),
  ],
);

export type Vote = typeof votes.$inferSelect;
export type VoteInsert = typeof votes.$inferInsert;

/** How one voter voted on one roll call, replaced as a set per vote. */
export const votePositions = pgTable(
  'vote_positions',
  {
    id: surrogateKeyColumn(),
    voteId: uuid('vote_id')
      .notNull()
      .references(() => votes.id, { onDelete: 'cascade' }),
    /** Null when the voter could not be resolved (reported by `just qa`). */
    legislatorId: uuid('legislator_id').references(() => legislators.id),
    /** bioguide id | LIS id | Open States person id | name fallback */
    voterKey: text('voter_key').notNull(),
    voterName: text('voter_name').notNull(),
    option: voteOptionEnum('option').notNull(),
    /** 'Yea' | 'Nay' | 'Not Voting' | 'Excused' ... */
    rawOption: text('raw_option').notNull(),
    party: text('party'),
    /** Set when the position vanishes from its vote's set; null = live (design rule 6). */
    removedAt: removedAtColumn(),
  },
  (table) => [
    unique('vote_positions_vote_id_voter_key_unique').on(table.voteId, table.voterKey),
    index('vote_positions_legislator_idx').on(table.legislatorId, table.voteId),
  ],
);

export type VotePosition = typeof votePositions.$inferSelect;
export type VotePositionInsert = typeof votePositions.$inferInsert;
