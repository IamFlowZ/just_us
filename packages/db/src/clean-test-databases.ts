/**
 * Drops throwaway test databases that killed test runs left behind. Backs `just db-clean-test`
 * (`--dry-run` lists them and drops nothing).
 *
 * The match is server-wide by name shape (`isThrowawayDatabaseName`), not tied to the configured
 * test database, so leftovers of deleted worktrees are found too. Only idle databases are dropped,
 * and never with FORCE: a database that gained a session in between is reported as in use and left
 * alone. Run it when no test suite is running against the server: a running file's database whose
 * pool went idle (pg.Pool closes idle clients after 10 s) shows no session and would be dropped.
 */
import { loadEnv } from '@just-us/shared';
import {
  describeConnectionString,
  dropDatabaseIfIdle,
  type IdleDropOutcome,
  listDatabaseSessionCounts,
} from './database-admin.js';
import { DatabaseConfigurationError } from './errors.js';
import { runScript } from './run-script.js';
import {
  formatThrowawayCleanupPreview,
  formatThrowawayCleanupResult,
  isThrowawayDatabaseName,
  parseCleanTestArguments,
  planThrowawayCleanup,
} from './throwaway-databases.js';

async function main(): Promise<void> {
  // Usage problems surface before the environment is read or any server is contacted.
  const cleanArguments = parseCleanTestArguments(process.argv.slice(2));
  const env = loadEnv();
  if (env.TEST_DATABASE_URL === undefined) {
    throw new DatabaseConfigurationError(
      'TEST_DATABASE_URL is not set: db-clean-test looks for throwaway test databases on its server. Copy .env.example to .env (just loads it).',
    );
  }
  const testUrl = env.TEST_DATABASE_URL.reveal();
  const plan = planThrowawayCleanup(await listDatabaseSessionCounts(testUrl));
  if (cleanArguments.dryRun) {
    console.error(formatThrowawayCleanupPreview(describeConnectionString(testUrl), plan));
    return;
  }
  const outcomes: Array<{ readonly name: string; readonly outcome: IdleDropOutcome }> = [];
  for (const name of plan.drop) {
    // The plan only holds throwaway names; re-checked here because this is the line that drops.
    if (!isThrowawayDatabaseName(name)) {
      throw new Error(`Refusing to drop "${name}": it is not a throwaway test database`);
    }
    outcomes.push({ name, outcome: await dropDatabaseIfIdle(testUrl, name) });
  }
  console.error(
    formatThrowawayCleanupResult({
      dropped: outcomes.filter(({ outcome }) => outcome === 'dropped').map(({ name }) => name),
      inUse: [
        ...plan.inUse,
        ...outcomes.filter(({ outcome }) => outcome === 'in-use').map(({ name }) => name),
      ].toSorted(),
    }),
  );
}

runScript(main);
