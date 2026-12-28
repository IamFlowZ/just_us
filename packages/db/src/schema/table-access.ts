/**
 * Who may read each table. Public tables are readable by the web site's read-only role
 * (`justus_web_reader`, migration 0004); private tables hold subscriber data or operator statistics and are never
 * granted to it. Metadata only: the grants themselves live in migrations. table-access.test.ts fails when a
 * schema table is missing here, or when the migrations' revoke list disagrees with the private set,
 * so a new table cannot merge unclassified.
 */

export const TABLE_ACCESS_LEVEL = { public: 'public', private: 'private' } as const;

export type TableAccessLevel = (typeof TABLE_ACCESS_LEVEL)[keyof typeof TABLE_ACCESS_LEVEL];

/** Every SQL table name in the schema, classified. */
export const TABLE_ACCESS = {
  legislators: TABLE_ACCESS_LEVEL.public,
  legislator_identifiers: TABLE_ACCESS_LEVEL.public,
  districts: TABLE_ACCESS_LEVEL.public,
  terms: TABLE_ACCESS_LEVEL.public,
  legislative_sessions: TABLE_ACCESS_LEVEL.public,
  bills: TABLE_ACCESS_LEVEL.public,
  bill_actions: TABLE_ACCESS_LEVEL.public,
  bill_versions: TABLE_ACCESS_LEVEL.public,
  sponsorships: TABLE_ACCESS_LEVEL.public,
  votes: TABLE_ACCESS_LEVEL.public,
  vote_positions: TABLE_ACCESS_LEVEL.public,
  summaries: TABLE_ACCESS_LEVEL.public,
  ingest_runs: TABLE_ACCESS_LEVEL.public,
  subscribers: TABLE_ACCESS_LEVEL.private,
  subscriber_districts: TABLE_ACCESS_LEVEL.private,
  magic_link_tokens: TABLE_ACCESS_LEVEL.private,
  // Private until a public digest archive exists (M2-04 Q4); flipping it needs a grant migration.
  digest_issues: TABLE_ACCESS_LEVEL.private,
  sends: TABLE_ACCESS_LEVEL.private,
  // Operator statistics (M2-25); no page shows them. Revoked in migration 0006.
  page_views_daily: TABLE_ACCESS_LEVEL.private,
  page_view_log_files: TABLE_ACCESS_LEVEL.private,
} as const satisfies Readonly<Record<string, TableAccessLevel>>;

/** A table name in {@link TABLE_ACCESS}. */
export type ClassifiedTableName = keyof typeof TABLE_ACCESS;

/** The NOLOGIN group role the web site reads through (migration 0004). */
export const WEB_READER_ROLE = 'justus_web_reader';

/** The NOLOGIN group role that writes subscribers (migration 0007). No DELETE: the purge runs as the owner. */
export const SUBSCRIBER_WRITER_ROLE = 'justus_subscriber_writer';

/** Exactly the tables {@link SUBSCRIBER_WRITER_ROLE} may SELECT, INSERT and UPDATE. */
export const SUBSCRIBER_WRITER_TABLES = [
  'subscribers',
  'subscriber_districts',
  'magic_link_tokens',
] as const satisfies readonly ClassifiedTableName[];

/** Table names at one access level, in {@link TABLE_ACCESS} order. */
export function listTablesWithAccess(level: TableAccessLevel): readonly ClassifiedTableName[] {
  return (Object.keys(TABLE_ACCESS) as ClassifiedTableName[]).filter(
    (tableName) => TABLE_ACCESS[tableName] === level,
  );
}
