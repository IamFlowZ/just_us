/**
 * `ingest federal`: Indiana's federal delegation, their legislation, House roll calls from
 * Congress.gov (Clerk XML as the fallback) and Senate roll calls from senate.gov (M1-05, wired by
 * M1-08 through `senateVotesStep`).
 *
 *   just ingest federal [--congress 119] [--since 2026-09-01] [--only members|bills|votes]
 *                       [--hydrate [n|all]] [--max-vanished <n>] [--allow-stale-menu] [--refresh]
 *                       [--rate <n>] [--dry-run]
 *
 * Exit codes: 0 ok · 1 a step failed or another run holds the lock · 2 invalid usage or
 * configuration · 3 every step succeeded but some items failed.
 */
import { createDatabase } from '@just-us/db';
import {
  type Clock,
  createHttpClient,
  createLogger,
  type Env,
  EnvValidationError,
  type FetchFunction,
  type Logger,
  loadEnv,
  systemClock,
} from '@just-us/shared';
import type { Command } from 'commander';
import {
  IngestAlreadyRunningError,
  IngestRunLockLostError,
  MissingApiKeyError,
} from '../common/errors.js';
import {
  congressGovHostOverrides,
  congressGovPacing,
} from '../federal/congress-gov/congress-gov-pacing.js';
import { createFederalDependencies } from '../federal/create-federal-dependencies.js';
import {
  DEFAULT_HYDRATION_BUDGET,
  FEDERAL_STEPS,
  HYDRATE_ALL,
  parseFederalOptions,
} from '../federal/federal-options.js';
import { EXIT_CODES, type ExitCode, runFederalIngest } from '../federal/run-federal-ingest.js';
import { MAX_VANISHED_VOTES_PER_FULL_PASS } from '../federal/senate/menu-loss-guard.js';
import { senateVotesStep as productionSenateVotesStep } from '../federal/senate/senate-votes-federal-step.js';
import type { SenateVotesStep } from '../federal/senate-step.js';
import { BILL_HYDRATION_CONCURRENCY } from '../federal/steps/bills-step.js';

/** Test and wiring seams; production uses the defaults. */
export interface FederalCommandOverrides {
  readonly loadEnv?: (() => Env) | undefined;
  readonly clock?: Clock | undefined;
  readonly fetch?: FetchFunction | undefined;
  readonly logger?: Logger | undefined;
  /** Default: the production step (`senateVotesStep`); tests inject `noSenateVotesStep`. */
  readonly senateVotesStep?: SenateVotesStep | undefined;
  /** Congress.gov page size (tests only). */
  readonly pageSize?: number | undefined;
}

function readEnv(overrides: FederalCommandOverrides): Env | undefined {
  try {
    return (overrides.loadEnv ?? loadEnv)();
  } catch (error) {
    if (error instanceof EnvValidationError) {
      console.error(error.message);
      return undefined;
    }
    throw error;
  }
}

/**
 * Parses and validates the flags (no I/O before that), loads the env, wires one HTTP client and one
 * database, runs, and returns the exit code. Unexpected errors propagate to the CLI entry point.
 */
export async function runFederalCommand(
  rawOptions: unknown,
  overrides: FederalCommandOverrides = {},
): Promise<ExitCode> {
  const clock = overrides.clock ?? systemClock;
  const parsed = parseFederalOptions(rawOptions, new Date(clock.now()));
  if (!parsed.ok) {
    console.error(parsed.error.message);
    return EXIT_CODES.invalidUsage;
  }
  const options = parsed.value;
  const env = readEnv(overrides);
  if (env === undefined) {
    return EXIT_CODES.invalidUsage;
  }
  const apiKey = env.CONGRESS_API_KEY;
  if (apiKey === undefined) {
    console.error(new MissingApiKeyError('CONGRESS_API_KEY').message);
    return EXIT_CODES.invalidUsage;
  }
  const logger =
    overrides.logger ??
    createLogger({
      level: env.LOG_LEVEL,
      stream: 'stderr',
      bindings: { component: 'ingest', command: 'federal' },
    });
  // One HttpClient per process (M1-03 §4); --rate replaces api.congress.gov's pacing only.
  const pacing = congressGovPacing(options.congressGovRequestsPerHour);
  const http = createHttpClient({
    logger,
    fetch: overrides.fetch,
    clock,
    hosts: congressGovHostOverrides(pacing),
  });
  const handle = createDatabase({ connectionString: env.DATABASE_URL.reveal() });
  try {
    const dependencies = createFederalDependencies({
      db: handle.db,
      http,
      apiKey,
      clock,
      logger,
      dryRun: options.dryRun,
      pageSize: overrides.pageSize,
      pacing,
      hydrationConcurrency: BILL_HYDRATION_CONCURRENCY,
    });
    const report = await runFederalIngest(
      {
        dependencies,
        database: handle.db,
        pool: handle.pool,
        http,
        senateVotesStep: overrides.senateVotesStep ?? productionSenateVotesStep,
      },
      options,
    );
    return report.exitCode;
  } catch (error) {
    if (error instanceof IngestAlreadyRunningError) {
      console.error(error.message);
      return EXIT_CODES.stepFailed;
    }
    if (error instanceof IngestRunLockLostError) {
      console.error(`${error.code}: ${error.message}`);
      return EXIT_CODES.stepFailed;
    }
    throw error;
  } finally {
    await handle.close();
  }
}

/** Registers the `federal` subcommand. */
export function registerFederalCommand(
  program: Command,
  overrides: FederalCommandOverrides = {},
): void {
  program
    .command('federal')
    .description(
      "Federal ingest: Indiana's delegation, their bills, and House and Senate roll calls",
    )
    .option('--congress <n>', 'congress number (default: the current congress)')
    .option(
      '--since <date>',
      'YYYY-MM-DD or ISO date-time (default: last successful watermark minus one day)',
    )
    .option('--only <step>', `run one step: ${FEDERAL_STEPS.join(' | ')}`)
    .option(
      '--hydrate [n]',
      `hydrate up to n bills (bare: ${DEFAULT_HYDRATION_BUDGET}; "${HYDRATE_ALL}" for every bill)`,
    )
    .option(
      '--max-vanished <n>',
      `most stored Senate votes one full pass may mark removed (default ${MAX_VANISHED_VOTES_PER_FULL_PASS})`,
    )
    .option(
      '--allow-stale-menu',
      'accept a Senate vote menu older than the last trusted one (one run)',
    )
    .option(
      '--rate <n>',
      "api.congress.gov requests per hour for this run (default 5000; at most the key's x-ratelimit-limit; leave headroom for other processes on the same key)",
    )
    .option(
      '--refresh',
      'full pass of every Senate session of the congress, closed sessions included (votes the menu no longer lists are marked removed, within --max-vanished)',
    )
    .option('--dry-run', 'fetch, map and diff without writing anything')
    .action(async (rawOptions: unknown) => {
      process.exitCode = await runFederalCommand(rawOptions, overrides);
    });
}
