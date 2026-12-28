/**
 * `ingest digest --input <dir> --output <dir>` (M2-26): renders the weekly operator digest from the host's
 * captures, the database and the site directory into <output>/digest.txt. deploy/bin/just-us-digest runs it
 * in the jobs container and uploads the file. Not a bill digest, and not the residents' digest (M4).
 *
 * Environment: DATABASE_URL, LOG_LEVEL, JUST_US_SITE_ROOT and, optionally, SITE_ADDRESS and WWW_SITE_ADDRESS
 * (never listed as referrers).
 *
 * Exit codes: 0 complete · 1 unexpected failure or no valid window, nothing written · 2 invalid usage or
 * configuration · 4 written, with at least one section not available.
 */
import { rename, writeFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { createDatabase } from '@just-us/db';
import {
  type Clock,
  createLogger,
  type Env,
  EnvValidationError,
  isJustUsError,
  loadEnv,
  systemClock,
} from '@just-us/shared';
import type { Command } from 'commander';
import { z } from 'zod';
import { openCaptureDirectory } from '../operator-digest/captures.js';
import { collectOperatorDigest } from '../operator-digest/collect-operator-digest.js';
import { unavailableSections } from '../operator-digest/digest-model.js';
import { openPublishedSite } from '../operator-digest/published-site.js';
import { renderOperatorDigest } from '../operator-digest/render-operator-digest.js';
import { buildOwnHosts } from '../page-views/referrer-host.js';

/** Exit 0 complete · 1 failure · 2 usage or configuration · 4 written, a section is missing. */
export const DIGEST_EXIT_CODES = { ok: 0, failure: 1, invalidUsage: 2, incomplete: 4 } as const;
/** One of {@link DIGEST_EXIT_CODES}. */
export type DigestExitCode = (typeof DIGEST_EXIT_CODES)[keyof typeof DIGEST_EXIT_CODES];

/** The file written into --output; deploy/bin/just-us-digest reads it. */
export const DIGEST_FILE_NAME = 'digest.txt';

/** Test and wiring seams; production uses the defaults. */
export interface DigestCommandOverrides {
  readonly loadEnv?: (() => Env) | undefined;
  /** Where JUST_US_SITE_ROOT, SITE_ADDRESS and WWW_SITE_ADDRESS are read. Default: process.env. */
  readonly siteEnvironment?: Readonly<Record<string, string | undefined>> | undefined;
  readonly clock?: Clock | undefined;
}

const COMMAND_NAME = 'ingest digest';
const USAGE = `usage: ${COMMAND_NAME} --input <absolute directory> --output <absolute directory>`;

const absoluteDirectory = z.string().refine(isAbsolute);
const optionsSchema = z.strictObject({ input: absoluteDirectory, output: absoluteDirectory });
const siteEnvironmentSchema = z.object({
  JUST_US_SITE_ROOT: absoluteDirectory,
  SITE_ADDRESS: z.string().trim().default(''),
  WWW_SITE_ADDRESS: z.string().trim().default(''),
});

function describeError(error: unknown): string {
  if (isJustUsError(error)) {
    return `${error.code}: ${error.message}`;
  }
  return error instanceof Error ? error.message : String(error);
}

function readEnv(overrides: DigestCommandOverrides): Env | undefined {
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

/** Written beside the target and renamed, so the host never sees half a digest. */
async function writeDigest(directory: string, body: string): Promise<void> {
  const target = join(directory, DIGEST_FILE_NAME);
  const partial = `${target}.partial`;
  await writeFile(partial, body, 'utf8');
  await rename(partial, target);
}

/** Validates options and environment (no I/O before that), renders, writes, returns an exit code. */
export async function runDigestCommand(
  rawOptions: unknown,
  unexpectedArguments: readonly string[] = [],
  overrides: DigestCommandOverrides = {},
): Promise<DigestExitCode> {
  const options = optionsSchema.safeParse(rawOptions);
  if (!options.success || unexpectedArguments.length > 0) {
    console.error(USAGE);
    return DIGEST_EXIT_CODES.invalidUsage;
  }
  const site = siteEnvironmentSchema.safeParse(overrides.siteEnvironment ?? process.env);
  if (!site.success) {
    console.error(`${COMMAND_NAME}: JUST_US_SITE_ROOT must be an absolute directory`);
    return DIGEST_EXIT_CODES.invalidUsage;
  }
  const env = readEnv(overrides);
  if (env === undefined) {
    return DIGEST_EXIT_CODES.invalidUsage;
  }
  const logger = createLogger({
    level: env.LOG_LEVEL,
    stream: 'stderr',
    bindings: { component: 'ingest', command: 'digest' },
  });
  const handle = createDatabase({ connectionString: env.DATABASE_URL.reveal() });
  handle.pool.on('error', (error) =>
    logger.error({ err: error }, 'Idle database connection failed'),
  );
  try {
    const digest = await collectOperatorDigest({
      db: handle.db,
      clock: overrides.clock ?? systemClock,
      logger,
      captures: openCaptureDirectory(options.data.input),
      site: openPublishedSite(site.data.JUST_US_SITE_ROOT),
      ownHosts: buildOwnHosts([site.data.SITE_ADDRESS, site.data.WWW_SITE_ADDRESS]),
    });
    await writeDigest(options.data.output, renderOperatorDigest(digest));
    const missing = unavailableSections(digest);
    logger.info({ window: digest.window, missing }, 'Operator digest written');
    return missing.length === 0 ? DIGEST_EXIT_CODES.ok : DIGEST_EXIT_CODES.incomplete;
  } catch (error) {
    logger.error({ err: error }, `${COMMAND_NAME} failed`);
    console.error(`${COMMAND_NAME} failed: ${describeError(error)}`);
    return DIGEST_EXIT_CODES.failure;
  } finally {
    await handle.close();
  }
}

/** Registers `digest`. Unknown options and arguments reach the command as a usage error. */
export function registerDigestCommand(
  program: Command,
  overrides: DigestCommandOverrides = {},
): void {
  program
    .command('digest')
    .description("Render the operator's weekly digest from the box's captures and the database")
    .option('--input <directory>', 'absolute directory holding the captures')
    .option('--output <directory>', 'absolute directory that receives digest.txt')
    .allowUnknownOption()
    .allowExcessArguments()
    .action(async (options: unknown, command: Command) => {
      process.exitCode = await runDigestCommand(options, command.args, overrides);
    });
}
