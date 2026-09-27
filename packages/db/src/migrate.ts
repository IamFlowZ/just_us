/**
 * Applies the committed migrations to DATABASE_URL. Backs `just db-migrate`.
 */
import { createDatabase } from './client.js';
import { describeConnectionString } from './database-admin.js';
import { readRequiredEnvironmentVariable } from './environment.js';
import { applyMigrations } from './migrations.js';
import { runScript } from './run-script.js';

async function main(): Promise<void> {
  const connectionString = readRequiredEnvironmentVariable('DATABASE_URL');
  const handle = createDatabase({ connectionString, maxConnections: 2 });
  try {
    await applyMigrations(handle);
    console.error(`Migrations applied to ${describeConnectionString(connectionString)}`);
  } finally {
    await handle.close();
  }
}

runScript(main);
