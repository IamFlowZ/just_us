/**
 * Drops and recreates the development and test databases, then migrates both. Backs
 * `just db-reset`. Each database is administered through the `postgres` maintenance database
 * on its own server (normally the same one).
 */
import { createDatabase } from './client.js';
import {
  isSameDatabase,
  parseDatabaseConnectionString,
  recreateDatabase,
} from './database-admin.js';
import { readRequiredEnvironmentVariable } from './environment.js';
import { DatabaseConfigurationError } from './errors.js';
import { applyMigrations } from './migrations.js';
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
  const developmentUrl = readRequiredEnvironmentVariable('DATABASE_URL');
  const testUrl = readRequiredEnvironmentVariable('TEST_DATABASE_URL');
  if (isSameDatabase(developmentUrl, testUrl)) {
    const development = parseDatabaseConnectionString(developmentUrl);
    const test = parseDatabaseConnectionString(testUrl);
    throw new DatabaseConfigurationError(
      `DATABASE_URL (${development.description}) and TEST_DATABASE_URL (${test.description}) both point at ${development.identity}; they must be different databases`,
    );
  }
  await resetAndMigrate(developmentUrl);
  await resetAndMigrate(testUrl);
}

runScript(main);
