/**
 * Drops and recreates the development and test databases, then migrates both. Backs
 * `just db-reset [--i-know-this-is-remote]`. Each database is administered through the `postgres`
 * maintenance database on its own server (normally the same one).
 *
 * Every refusal happens before any statement: unknown arguments, an invalid environment, the two
 * variables naming one database, a `*_production` name (never reset), and a server that is not on
 * this machine (unless --i-know-this-is-remote).
 */
import { loadEnv } from '@just-us/shared';
import { createDatabase } from './client.js';
import { parseDatabaseConnectionString, recreateDatabase } from './database-admin.js';
import { DatabaseConfigurationError } from './errors.js';
import { applyMigrations } from './migrations.js';
import { assertDatabaseResettable, parseResetArguments } from './reset-guard.js';
import { runScript } from './run-script.js';

async function resetAndMigrate(connectionString: string): Promise<void> {
  const { description } = parseDatabaseConnectionString(connectionString);
  await recreateDatabase(connectionString);
  const handle = createDatabase({ connectionString, maxConnections: 2 });
  try {
    await applyMigrations(handle);
  } finally {
    await handle.close();
  }
  console.error(`Recreated and migrated ${description}`);
}

async function main(): Promise<void> {
  // Usage problems surface before the environment is read.
  const resetArguments = parseResetArguments(process.argv.slice(2));
  const env = loadEnv();
  if (env.TEST_DATABASE_URL === undefined) {
    throw new DatabaseConfigurationError(
      'TEST_DATABASE_URL is not set: db-reset recreates the test database too. Copy .env.example to .env (just loads it).',
    );
  }
  const developmentUrl = env.DATABASE_URL.reveal();
  const testUrl = env.TEST_DATABASE_URL.reveal();
  const development = parseDatabaseConnectionString(developmentUrl);
  const test = parseDatabaseConnectionString(testUrl);
  if (development.identity === test.identity) {
    throw new DatabaseConfigurationError(
      `DATABASE_URL (${development.description}) and TEST_DATABASE_URL (${test.description}) both point at ${development.identity}; they must be different databases`,
    );
  }
  assertDatabaseResettable(development, 'DATABASE_URL', resetArguments);
  assertDatabaseResettable(test, 'TEST_DATABASE_URL', resetArguments);
  await resetAndMigrate(developmentUrl);
  await resetAndMigrate(testUrl);
}

runScript(main);
