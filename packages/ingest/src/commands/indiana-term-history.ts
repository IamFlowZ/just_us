/**
 * `ingest indiana-term-history` (M2-17): re-dates Indiana terms from the openstates/people YAML at a
 * pinned commit, so `terms.start_on` is the published first day where Open States publishes one.
 * Reads GitHub only (two api.github.com listings, one raw.githubusercontent.com file per held
 * legislator); never the Open States API, and no API key is read.
 *
 *   just ingest indiana-term-history --dry-run                  print the plan, write nothing
 *   just ingest indiana-term-history                            write it (under the Indiana run lock)
 *   just ingest indiana-term-history --commit <40-hex sha>      another commit of openstates/people
 *
 * Exit codes: 0 ok · 1 failure, or an Indiana ingest holds the run lock · 2 invalid usage or configuration.
 */
import { createDatabase } from '@just-us/db';
import {
  createHttpClient,
  createLogger,
  type Env,
  EnvValidationError,
  type FetchFunction,
  isJustUsError,
  loadEnv,
  recordingFetch,
  systemClock,
} from '@just-us/shared';
import type { Command } from 'commander';
import { z } from 'zod';
import { createDryRunIngestRunStore, createIngestRunStore } from '../common/ingest-run-store.js';
import { createPeopleRepoClient } from '../indiana/client/people-repo-client.js';
import {
  GIT_COMMIT_SHA_PATTERN,
  OPENSTATES_PEOPLE_DEFAULT_COMMIT,
} from '../indiana/client/people-repo-dtos.js';
import { runLockedIndianaTermHistory } from '../indiana/command/run-term-history.js';
import { formatTermHistoryReport } from '../indiana/command/term-history-report.js';

/** Exit 0 ok · 1 failure or a run in progress · 2 usage. */
export const TERM_HISTORY_EXIT_CODES = { ok: 0, failure: 1, invalidUsage: 2 } as const;
/** One of {@link TERM_HISTORY_EXIT_CODES}. */
export type TermHistoryExitCode =
  (typeof TERM_HISTORY_EXIT_CODES)[keyof typeof TERM_HISTORY_EXIT_CODES];

/** The options; anything else is a usage error. */
export const termHistoryOptionsSchema = z
  .object({
    commit: z
      .string()
      .trim()
      .regex(GIT_COMMIT_SHA_PATTERN, {
        message: '--commit must be a full 40-character lowercase hex SHA',
      })
      .default(OPENSTATES_PEOPLE_DEFAULT_COMMIT),
    dryRun: z.boolean().optional(),
    recordFixtures: z.string().trim().min(1).optional(),
  })
  .strict();

/** Test and wiring seams; production uses the defaults. */
export interface TermHistoryOverrides {
  readonly loadEnv?: (() => Env) | undefined;
  readonly writeStderr?: ((text: string) => void) | undefined;
  /** Replaces globalThis.fetch under the HttpClient (tests replay recorded fixtures). */
  readonly fetch?: FetchFunction | undefined;
}

const COMMAND_NAME = 'ingest indiana-term-history';
const USAGE = `usage: ${COMMAND_NAME} [--commit <sha>] [--dry-run] [--record-fixtures <directory>]`;
const UNEXPECTED_ARGUMENTS_KEY = 'unexpectedArguments';

function describeUsageProblem(rawOptions: unknown, error: z.ZodError): string {
  const unexpected =
    typeof rawOptions === 'object' && rawOptions !== null && UNEXPECTED_ARGUMENTS_KEY in rawOptions
      ? rawOptions[UNEXPECTED_ARGUMENTS_KEY]
      : undefined;
  if (Array.isArray(unexpected) && unexpected.length > 0) {
    return `${COMMAND_NAME}: unknown arguments: ${unexpected.map(String).join(' ')}\n${USAGE}`;
  }
  return `${COMMAND_NAME}: invalid options: ${error.issues.map((issue) => issue.message).join('; ')}\n${USAGE}`;
}

function describeError(error: unknown): string {
  if (isJustUsError(error)) {
    return `${error.code}: ${error.message}`;
  }
  return error instanceof Error ? error.message : String(error);
}

/**
 * Validates the options (no I/O before that), loads the environment (DATABASE_URL and LOG_LEVEL;
 * no API key), runs the backfill (under the run lock unless dry) and prints the report to stderr.
 */
export async function runIndianaTermHistoryCommand(
  rawOptions: unknown,
  overrides: TermHistoryOverrides = {},
): Promise<TermHistoryExitCode> {
  const parsed = termHistoryOptionsSchema.safeParse(rawOptions ?? {});
  if (!parsed.success) {
    console.error(describeUsageProblem(rawOptions, parsed.error));
    return TERM_HISTORY_EXIT_CODES.invalidUsage;
  }
  let env: Env;
  try {
    env = (overrides.loadEnv ?? loadEnv)();
  } catch (error) {
    if (error instanceof EnvValidationError) {
      console.error(error.message);
      return TERM_HISTORY_EXIT_CODES.invalidUsage;
    }
    throw error;
  }
  const logger = createLogger({
    level: env.LOG_LEVEL,
    stream: 'stderr',
    bindings: { component: 'ingest', command: 'indiana-term-history' },
  });
  const writeStderr = overrides.writeStderr ?? ((text: string) => process.stderr.write(text));
  const dryRun = parsed.data.dryRun === true;
  const recordFixtures = parsed.data.recordFixtures;
  const http = createHttpClient({
    logger,
    fetch:
      recordFixtures === undefined
        ? overrides.fetch
        : recordingFetch({ directory: recordFixtures, fetch: overrides.fetch }),
  });
  const handle = createDatabase({ connectionString: env.DATABASE_URL.reveal() });
  handle.pool.on('error', (error) =>
    logger.error({ err: error }, 'Idle database connection failed'),
  );
  try {
    const report = await runLockedIndianaTermHistory(
      handle.pool,
      {
        db: handle.db,
        peopleRepo: createPeopleRepoClient({ http }),
        logger,
        runStore: dryRun
          ? createDryRunIngestRunStore(handle.db)
          : createIngestRunStore(handle.db, systemClock),
      },
      { commit: parsed.data.commit, dryRun },
    );
    for (const line of formatTermHistoryReport(report)) {
      writeStderr(`${line}\n`);
    }
    return TERM_HISTORY_EXIT_CODES.ok;
  } catch (error) {
    logger.error({ err: error }, `${COMMAND_NAME} failed`);
    console.error(`${COMMAND_NAME} failed: ${describeError(error)}`);
    return TERM_HISTORY_EXIT_CODES.failure;
  } finally {
    await handle.close();
  }
}

/** Registers `indiana-term-history`. Unknown options and arguments reach the command as a usage error. */
export function registerIndianaTermHistoryCommand(
  program: Command,
  overrides: TermHistoryOverrides = {},
): void {
  program
    .command('indiana-term-history')
    .description(
      'Re-date Indiana terms from the openstates/people YAML at a pinned commit (GitHub only; --dry-run prints the plan)',
    )
    .option(
      '--commit <sha>',
      `openstates/people commit (default ${OPENSTATES_PEOPLE_DEFAULT_COMMIT})`,
    )
    .option('--dry-run', 'print the planned changes and write nothing (no lock, no run row)')
    .option('--record-fixtures <directory>', 'dev only: record every HTTP exchange to a directory')
    .allowUnknownOption()
    .allowExcessArguments()
    .action(async (options: unknown, command: Command) => {
      const bag = typeof options === 'object' && options !== null ? options : {};
      process.exitCode = await runIndianaTermHistoryCommand(
        command.args.length > 0 ? { ...bag, [UNEXPECTED_ARGUMENTS_KEY]: command.args } : bag,
        overrides,
      );
    });
}
