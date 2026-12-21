/**
 * People and places: legislators, their cross-source identifiers, districts, and terms.
 * Mirrors the "People and places" section of docs/design/schema.md.
 */
import { sql } from 'drizzle-orm';
import {
  boolean,
  char,
  check,
  date,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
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
import { chamberEnum, governmentLevelEnum, sourceSystemEnum, termDateSourceEnum } from './enums.js';

/**
 * A federal or Indiana legislator, upserted by source key and never deleted (marked inactive
 * instead).
 */
export const legislators = pgTable(
  'legislators',
  {
    id: surrogateKeyColumn(),
    level: governmentLevelEnum('level').notNull(),
    /** congress_gov | openstates */
    source: sourceSystemEnum('source').notNull(),
    /** bioguideId | ocd-person/<uuid> */
    sourceId: text('source_id').notNull(),
    /** URL-safe public identifier: 'todd-young', 'andre-carson'. */
    slug: text('slug').notNull().unique(),
    displayName: text('display_name').notNull(),
    givenName: text('given_name'),
    familyName: text('family_name'),
    /** Normalized: 'Republican' | 'Democratic' | 'Independent' | ... (open vocabulary). */
    party: text('party'),
    imageUrl: text('image_url'),
    websiteUrl: text('website_url'),
    /** State legislators publish these; federal members do not. */
    email: text('email'),
    /** Has a current term; maintained by ingest. Legislators are never deleted. */
    isActive: boolean('is_active').notNull().default(false),
    sourceUrl: text('source_url'),
    sourceUpdatedAt: timestamptzColumn('source_updated_at'),
    raw: jsonb('raw'),
    createdAt: createdAtColumn(),
    updatedAt: updatedAtColumn(),
  },
  (table) => [unique('legislators_source_source_id_unique').on(table.source, table.sourceId)],
);

export type Legislator = typeof legislators.$inferSelect;
export type LegislatorInsert = typeof legislators.$inferInsert;

/**
 * Identifier schemes seen so far. The column is open `text` because sources add schemes;
 * this list documents the known ones.
 */
export const KNOWN_LEGISLATOR_IDENTIFIER_SCHEMES = [
  'bioguide',
  'lis',
  'govtrack',
  'opensecrets',
  'fec',
  'wikidata',
  'openstates',
  'iga',
  'thomas',
  'votesmart',
  'ballotpedia',
] as const;
export type KnownLegislatorIdentifierScheme = (typeof KNOWN_LEGISLATOR_IDENTIFIER_SCHEMES)[number];

/**
 * Cross-source identity. senate.gov votes use LIS ids, not bioguide ids, and one person can
 * appear in both Open States (state) and Congress.gov (federal).
 *
 * Write policy (M1-09 A17): all or nothing per legislator. A legislator's row, its identifiers and
 * its terms from one load are written in one transaction (one per member, or one per roster), so a
 * reader never sees a legislator without the identifiers and terms of the same load. Identifiers
 * are upserted on `(legislator_id, scheme)` managing only `value`, and never removed (no
 * `removed_at`, no writer deletes). A `(scheme, value)` held by another legislator is never moved
 * silently: the writer fails or skips the item; the unique violation is not control flow. Writers
 * of the same legislators run under one run-level advisory lock.
 */
export const legislatorIdentifiers = pgTable(
  'legislator_identifiers',
  {
    legislatorId: uuid('legislator_id')
      .notNull()
      .references(() => legislators.id, { onDelete: 'cascade' }),
    scheme: text('scheme').notNull(),
    value: text('value').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.legislatorId, table.scheme] }),
    unique('legislator_identifiers_scheme_value_unique').on(table.scheme, table.value),
  ],
);

export type LegislatorIdentifier = typeof legislatorIdentifiers.$inferSelect;
export type LegislatorIdentifierInsert = typeof legislatorIdentifiers.$inferInsert;

/**
 * A district, or the statewide US Senate seat, under one redistricting cycle; subscribers resolve
 * to these rows.
 */
export const districts = pgTable(
  'districts',
  {
    id: surrogateKeyColumn(),
    level: governmentLevelEnum('level').notNull(),
    chamber: chamberEnum('chamber').notNull(),
    /** 'IN' for the MVP; kept for later states. */
    state: char('state', { length: 2 }).notNull(),
    /** Null for the statewide US Senate "district". */
    number: integer('number'),
    /** 'IN-CD-07' | 'IN-US-SEN' | 'IN-SD-07' | 'IN-HD-100' */
    code: text('code').notNull(),
    /** '1807' (CD), '18007' (SLDU), '18100' (SLDL); null for the US Senate. */
    censusGeoid: text('census_geoid'),
    name: text('name').notNull(),
    /** First election year the map was used; bumps on redistricting. */
    cycle: text('cycle').notNull().default('2022'),
    createdAt: createdAtColumn(),
    updatedAt: updatedAtColumn(),
  },
  (table) => [
    unique('districts_code_cycle_unique').on(table.code, table.cycle),
    // `nulls not distinct` so the single statewide row (number null) cannot be duplicated.
    unique('districts_seat_unique')
      .on(table.level, table.chamber, table.state, table.number, table.cycle)
      .nullsNotDistinct(),
  ],
);

export type District = typeof districts.$inferSelect;
export type DistrictInsert = typeof districts.$inferInsert;

/**
 * A legislator holding a seat over a time range. Resolves "who represents district X on
 * date D", survives the January 2027 turnover, and attributes historical votes to the right seat.
 *
 * Write policy (M1-09 A17): all or nothing per legislator, in one transaction with the legislator's
 * row and identifiers; deactivation and closing that legislator's open terms share one transaction
 * too. A writer reconciles only its own source: `markRowsRemoved` scoped by `terms.legislatorId`
 * and `terms.sourceRef`, then an upsert on `(legislator_id, district_id, start_on)`, which restores a
 * returning term with the same id. A seat that ends is closed with `end_on`; removal is only for
 * terms that vanished from their source (corrections).
 */
export const terms = pgTable(
  'terms',
  {
    id: surrogateKeyColumn(),
    legislatorId: uuid('legislator_id')
      .notNull()
      .references(() => legislators.id, { onDelete: 'cascade' }),
    districtId: uuid('district_id')
      .notNull()
      .references(() => districts.id),
    chamber: chamberEnum('chamber').notNull(),
    /** Party during this term; people switch. */
    party: text('party'),
    startOn: date('start_on').notNull(),
    /** Null = current. */
    endOn: date('end_on'),
    /** 'congress:119' | 'openstates:current_role' | 'congress_legislators' */
    sourceRef: text('source_ref'),
    /**
     * M2-17. 'published' when a source states the first day (Indiana: openstates/people YAML at a
     * pinned commit); 'derived' when our ingest computed it from what it observed. Federal terms are
     * computed from term years and stay 'derived'.
     */
    startSource: termDateSourceEnum('start_source').notNull().default('derived'),
    /** M2-17. Describes `end_on`; an open term is always 'derived' (check `terms_open_end_derived`). */
    endSource: termDateSourceEnum('end_source').notNull().default('derived'),
    createdAt: createdAtColumn(),
    updatedAt: updatedAtColumn(),
    /**
     * Set when a source correction drops the term from the member's set; null = live (design
     * rule 6). Closing a term (`end_on`) is not removal.
     */
    removedAt: removedAtColumn(),
  },
  (table) => [
    unique('terms_legislator_id_district_id_start_on_unique').on(
      table.legislatorId,
      table.districtId,
      table.startOn,
    ),
    index('terms_current_idx').on(table.districtId).where(sql`${table.endOn} is null`),
    check(
      'terms_open_end_derived',
      sql`${table.endOn} is not null or ${table.endSource} = 'derived'`,
    ),
  ],
);

export type Term = typeof terms.$inferSelect;
export type TermInsert = typeof terms.$inferInsert;
