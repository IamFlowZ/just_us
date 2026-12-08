/**
 * Seeds Indiana's district rows and the tracked legislative sessions into DATABASE_URL.
 * Idempotent: rerunning reports every row as unchanged. Backs `just db-seed`.
 */
import { loadEnv } from '@just-us/shared';
import { createDatabase } from './client.js';
import { describeConnectionString } from './database-admin.js';
import type { UpsertOutcomeCounts } from './loaders/upsert-outcome.js';
import { runScript } from './run-script.js';
import { seedAll } from './seed/index.js';

async function main(): Promise<void> {
  // EnvValidationError names every missing or invalid variable; revealed only where it is used.
  const connectionString = loadEnv().DATABASE_URL.reveal();
  const handle = createDatabase({ connectionString, maxConnections: 2 });
  try {
    const report = await seedAll(handle.db);
    const describe = (label: string, outcome: UpsertOutcomeCounts): string =>
      `${label}: ${outcome.inserted} inserted, ${outcome.updated} updated, ${outcome.unchanged} unchanged`;
    const activated = report.activatedSessions
      .map((session) => `${session.level}:${session.identifier}`)
      .join(', ');
    const activation =
      activated === ''
        ? ''
        : `; activated ${activated}, ${report.sessionActiveFlagsChanged} other session(s) deactivated`;
    console.error(
      `Seeded ${describeConnectionString(connectionString)} (${describe('districts', report.districts)}; ${describe('sessions', report.sessions)}${activation})`,
    );
  } finally {
    await handle.close();
  }
}

runScript(main);
