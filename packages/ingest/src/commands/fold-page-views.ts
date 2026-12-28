/**
 * `ingest fold-page-views <directory>` (M2-25): folds the rolled access-log files in <directory> into
 * `page_views_daily` and deletes them. deploy/bin/just-us-fold-page-views moves the files there and runs
 * this in the jobs container once a day.
 *
 * Environment: DATABASE_URL, LOG_LEVEL, SITE_ADDRESS (this site's host; its referrers are internal
 * clicks) and, optionally, WWW_SITE_ADDRESS. The last two come from host.env through compose.staging.yml.
 *
 * Exit codes: 0 ok · 1 failure, a file that could not be folded, or another fold running · 2 invalid
 * usage or configuration.
 */
import { isAbsolute } from 'node:path';
import { createDatabase } from '@just-us/db';
import {
  createLogger,
  type Env,
  EnvValidationError,
  isJustUsError,
  loadEnv,
  systemClock,
} from '@just-us/shared';
import type { Command } from 'commander';
import { z } from 'zod';
import { withTryAdvisoryLock } from '../common/advisory-lock.js';
import { createIngestRunStore } from '../common/ingest-run-store.js';
import { foldPageViews, PAGE_VIEW_FOLD_ADVISORY_LOCK_KEY } from '../page-views/fold-page-views.js';
import { createPageViewStore } from '../page-views/page-view-store.js';
import { buildOwnHosts, type OwnHosts } from '../page-views/referrer-host.js';
import { openRolledLogDirectory } from '../page-views/rolled-log-directory.js';

/** Exit 0 ok · 1 failure · 2 usage or configuration. */
export const FOLD_EXIT_CODES = { ok: 0, failure: 1, invalidUsage: 2 } as const;
/** One of {@link FOLD_EXIT_CODES}. */
export type FoldExitCode = (typeof FOLD_EXIT_CODES)[keyof typeof FOLD_EXIT_CODES];

/** Test and wiring seams; production uses the defaults. */
export interface FoldPageViewsOverrides {
  readonly loadEnv?: (() => Env) | undefined;
  /** Where SITE_ADDRESS and WWW_SITE_ADDRESS are read. Default: process.env. */
  readonly siteEnvironment?: Readonly<Record<string, string | undefined>> | undefined;
}

const COMMAND_NAME = 'ingest fold-page-views';
const USAGE = `usage: ${COMMAND_NAME} <absolute directory of rolled access-log files>`;

const argumentsSchema = z.tuple([z.string().refine(isAbsolute)]);
const siteEnvironmentSchema = z.object({
  SITE_ADDRESS: z.string().trim().min(1),
  WWW_SITE_ADDRESS: z.string().trim().default(''),
});

function describeError(error: unknown): string {
  if (isJustUsError(error)) {
    return `${error.code}: ${error.message}`;
  }
  return error instanceof Error ? error.message : String(error);
}

function readOwnHosts(
  environment: Readonly<Record<string, string | undefined>>,
): OwnHosts | undefined {
  const parsed = siteEnvironmentSchema.safeParse(environment);
  return parsed.success
    ? buildOwnHosts([parsed.data.SITE_ADDRESS, parsed.data.WWW_SITE_ADDRESS])
    : undefined;
}

/** Validates the arguments and environment (no I/O before that), folds under the run lock, returns an exit code. */
export async function runFoldPageViewsCommand(
  rawArguments: readonly string[],
  overrides: FoldPageViewsOverrides = {},
): Promise<FoldExitCode> {
  const parsedArguments = argumentsSchema.safeParse(rawArguments);
  if (!parsedArguments.success) {
    console.error(USAGE);
    return FOLD_EXIT_CODES.invalidUsage;
  }
  const [directoryPath] = parsedArguments.data;
  const ownHosts = readOwnHosts(overrides.siteEnvironment ?? process.env);
  if (ownHosts === undefined) {
    // Without it every internal click would be stored as a visit from another website.
    console.error(`${COMMAND_NAME}: SITE_ADDRESS (this site's hostname) must be set`);
    return FOLD_EXIT_CODES.invalidUsage;
  }
  let env: Env;
  try {
    env = (overrides.loadEnv ?? loadEnv)();
  } catch (error) {
    if (error instanceof EnvValidationError) {
      console.error(error.message);
      return FOLD_EXIT_CODES.invalidUsage;
    }
    throw error;
  }
  const logger = createLogger({
    level: env.LOG_LEVEL,
    stream: 'stderr',
    bindings: { component: 'ingest', command: 'fold-page-views' },
  });
  const handle = createDatabase({ connectionString: env.DATABASE_URL.reveal() });
  handle.pool.on('error', (error) =>
    logger.error({ err: error }, 'Idle database connection failed'),
  );
  try {
    const report = await withTryAdvisoryLock(
      handle.pool,
      PAGE_VIEW_FOLD_ADVISORY_LOCK_KEY,
      (lockLost) =>
        foldPageViews({
          directory: openRolledLogDirectory(directoryPath),
          store: createPageViewStore(handle.db),
          runs: createIngestRunStore(handle.db, systemClock),
          clock: systemClock,
          logger,
          ownHosts,
          lockLost,
        }),
      { logger },
    );
    logger.info({ ...report }, 'Page views folded');
    return report.filesFailed === 0 ? FOLD_EXIT_CODES.ok : FOLD_EXIT_CODES.failure;
  } catch (error) {
    logger.error({ err: error }, `${COMMAND_NAME} failed`);
    console.error(`${COMMAND_NAME} failed: ${describeError(error)}`);
    return FOLD_EXIT_CODES.failure;
  } finally {
    await handle.close();
  }
}

/** Registers `fold-page-views`. Unknown options and extra arguments reach the command as a usage error. */
export function registerFoldPageViewsCommand(
  program: Command,
  overrides: FoldPageViewsOverrides = {},
): void {
  program
    .command('fold-page-views')
    .description('Count the page views in rolled access-log files, then delete the files')
    .argument('[directory]', 'absolute directory holding the rolled files')
    .allowUnknownOption()
    .allowExcessArguments()
    .action(async (_directory: unknown, _options: unknown, command: Command) => {
      process.exitCode = await runFoldPageViewsCommand(command.args, overrides);
    });
}
