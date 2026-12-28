/**
 * `@just-us/db`: the Drizzle schema, client factory, migrations, idempotent loader primitives,
 * and reference-data seeds. Test helpers live in `@just-us/db/testing`.
 */
export {
  attachCheckedOutClientErrorListener,
  type CreateDatabaseOptions,
  createDatabase,
  type Database,
  type DatabaseExecutor,
  type DatabaseHandle,
  type DatabaseSchema,
  DEFAULT_CONNECTION_TIMEOUT_MILLIS,
  DEFAULT_MAX_CONNECTIONS,
} from './client.js';
export {
  describeConnectionString,
  dropDatabase,
  isSameDatabase,
  type ParsedDatabaseConnectionString,
  parseDatabaseConnectionString,
  quotePostgresIdentifier,
  recreateDatabase,
} from './database-admin.js';
export * from './errors.js';
export * from './loaders/index.js';
export {
  type ApplyMigrationsOptions,
  applyMigrations,
  DEFAULT_MIGRATION_LOCK_TIMEOUT_MILLIS,
  MIGRATION_ADVISORY_LOCK_KEY,
  MIGRATIONS_FOLDER,
} from './migrations.js';
export * from './removable-table.js';
export * from './schema/index.js';
export * as schema from './schema/index.js';
export {
  type ClassifiedTableName,
  listTablesWithAccess,
  SUBSCRIBER_WRITER_ROLE,
  SUBSCRIBER_WRITER_TABLES,
  TABLE_ACCESS,
  TABLE_ACCESS_LEVEL,
  type TableAccessLevel,
  WEB_READER_ROLE,
} from './schema/table-access.js';
export {
  buildIndianaDistrictSeedRows,
  INDIANA_DISTRICT_CYCLE,
  INDIANA_STATE_FIPS,
  INDIANA_US_SENATE_DISTRICT_CODE,
  SEEDED_LEGISLATIVE_SESSIONS,
  type SeedReport,
  type SessionNaturalKey,
  seedAll,
} from './seed/index.js';
export {
  classifyTransactionFailure,
  type DatabaseTransaction,
  type TransactionFailureInput,
  withTransaction,
} from './with-transaction.js';
