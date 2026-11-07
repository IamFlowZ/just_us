/**
 * Applies the committed migrations to DATABASE_URL. Backs `just db-migrate`.
 */
import { loadEnv } from '@just-us/shared';
import { createDatabase } from './client.js';
import { describeConnectionString } from './database-admin.js';
import { applyMigrations } from './migrations.js';
import { runScript } from './run-script.js';

async function main(): Promise<void> {
  // EnvValidationError names every missing or invalid variable; revealed only where it is used.
  const connectionString = loadEnv().DATABASE_URL.reveal();
  const handle = createDatabase({ connectionString, maxConnections: 2 });
  try {
    await applyMigrations(handle);
    console.error(`Migrations applied to ${describeConnectionString(connectionString)}`);
  } finally {
    await handle.close();
  }
}

runScript(main);
