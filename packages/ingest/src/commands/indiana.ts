/**
 * `ingest indiana` (card M1-06): Indiana sessions, legislators, bills, sponsorships, actions,
 * versions and floor votes from Open States v3, or from a per-session bulk CSV archive.
 *
 *   just ingest indiana                               incremental, active session (first run: full)
 *   just ingest indiana --session 2026 --full         weekly rescan
 *   just ingest indiana --from-bulk ~/Downloads/IN_2026_csv_<id>.zip
 *   just ingest indiana --bill "HB 1065" --bill SB164
 *   just ingest indiana --dry-run
 *
 * Exit codes: 0 success, 1 failure, 75 clean stop on the Open States daily quota (run again after
 * the reset at 00:00 UTC).
 */
import { readFile } from 'node:fs/promises';
import { createDatabase } from '@just-us/db';
import {
  createHttpClient,
  createLogger,
  isJustUsError,
  KNOWN_HOSTS,
  loadEnv,
  recordingFetch,
  systemClock,
} from '@just-us/shared';
import type { Command } from 'commander';
import { createOpenStatesClient } from '../indiana/client/open-states-client.js';
import { planDailyBudget, startOfUtcDay } from '../indiana/command/daily-budget.js';
import { validateIndianaIngestFlags } from '../indiana/command/indiana-options.js';
import { renderIndianaIngestReport } from '../indiana/command/indiana-report.js';
import { createRequestMeter } from '../indiana/command/request-meter.js';
import { runIndianaIngest } from '../indiana/command/run-indiana-ingest.js';
import { EXIT_CODES, type IndianaExitCode } from '../indiana/constants.js';
import { OpenStatesApiKeyMissingError } from '../indiana/errors.js';
import {
  recordIngestRunApiRequests,
  sumApiRequestsSince,
} from '../indiana/support/ingest-run-log.js';

function collectRepeated(value: string, previous: readonly string[]): readonly string[] {
  return [...previous, value];
}

function describeError(error: unknown): string {
  if (isJustUsError(error)) {
    return `${error.code}: ${error.message}`;
  }
  return error instanceof Error ? error.message : String(error);
}

/**
 * Parses the flags, wires env → logger → database → daily budget (seeded from today's
 * `ingest_runs`, persisted through the client's `onConsumed` hook) → HttpClient → Open States
 * client, runs the ingest, prints the report on stderr, and returns the exit code.
 */
export async function runIndianaCommand(
  rawOptions: unknown,
  environment: Readonly<Record<string, string | undefined>> = process.env,
): Promise<IndianaExitCode> {
  const flags = validateIndianaIngestFlags(rawOptions);
  if (!flags.ok) {
    console.error(describeError(flags.error));
    return EXIT_CODES.failure;
  }
  let env: ReturnType<typeof loadEnv>;
  try {
    env = loadEnv(environment);
  } catch (error) {
    console.error(describeError(error));
    return EXIT_CODES.failure;
  }
  if (env.OPENSTATES_API_KEY === undefined) {
    // Before any database access: every run reads sessions and people from the API.
    console.error(describeError(new OpenStatesApiKeyMissingError()));
    return EXIT_CODES.failure;
  }
  const logger = createLogger({
    level: env.LOG_LEVEL,
    stream: 'stderr',
    bindings: { command: 'ingest indiana' },
  });
  const handle = createDatabase({ connectionString: env.DATABASE_URL.reveal() });
  handle.pool.on('error', (error) =>
    logger.error({ err: error }, 'Idle database connection failed'),
  );
  try {
    const now = new Date(systemClock.now());
    const usedToday = await sumApiRequestsSince(handle.db, 'openstates', startOfUtcDay(now));
    const budget = planDailyBudget(usedToday, now);
    const requestMeter = createRequestMeter(
      (runId, requests) =>
        recordIngestRunApiRequests(
          handle.db,
          runId,
          requests.apiRequests,
          requests.apiRequestsAfterStartDay,
        ),
      systemClock,
    );
    const http = createHttpClient({
      logger,
      fetch:
        flags.value.recordFixtures === undefined
          ? undefined
          : recordingFetch({ directory: flags.value.recordFixtures }),
      dailyBudgets: {
        [KNOWN_HOSTS.openStates]: { consumedToday: usedToday, onConsumed: requestMeter.onConsumed },
      },
    });
    const openStates = createOpenStatesClient({ http, apiKey: env.OPENSTATES_API_KEY });
    const report = await runIndianaIngest(
      {
        db: handle.db,
        http,
        openStates,
        budget,
        requestMeter,
        clock: systemClock,
        logger,
        readLocalFile: async (path) => new Uint8Array(await readFile(path)),
      },
      flags.value,
    );
    console.error(renderIndianaIngestReport(report));
    return report.exitCode;
  } catch (error) {
    logger.error({ err: error }, 'ingest indiana failed');
    console.error(`ingest indiana failed: ${describeError(error)}`);
    return EXIT_CODES.failure;
  } finally {
    await handle.close();
  }
}

/** Registers the `indiana` subcommand. */
export function registerIndianaCommand(program: Command): void {
  program
    .command('indiana')
    .description('Ingest Indiana sessions, legislators, bills and floor votes from Open States')
    .option(
      '--session <identifier>',
      'Open States session identifier (default: the active session)',
    )
    .option(
      '--since <date>',
      'incremental window start: YYYY-MM-DD (midnight UTC) or an ISO date-time with an offset',
    )
    .option('--full', 'rescan every bill of the session')
    .option(
      '--from-bulk <source>',
      'load the per-session CSV zip: a local path or an https://data.openstates.org/… URL',
    )
    .option(
      '--bill <identifier>',
      'refresh one bill, e.g. "HB 1065" (repeatable)',
      collectRepeated,
      [],
    )
    .option('--dry-run', 'fetch and map, write nothing (the API budget is still spent)')
    .option('--record-fixtures <directory>', 'dev only: record every HTTP exchange to a directory')
    .action(async (options: unknown) => {
      process.exitCode = await runIndianaCommand(options);
    });
}
