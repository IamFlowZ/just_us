/**
 * `release-site` (the jobs image's `release-site` word; M2-10 §3.5, §4.3): decide whether the site
 * needs a new release; if so build it into `releases/<name>.partial`, check it, write release.json,
 * rename it into place, swap `current` atomically and prune old releases. One log line per run.
 *
 *   release-site [--site-root <dir>] [--force] [--keep <n>] [--allow-fallback-origin]
 *
 * Environment: JUST_US_SITE_ROOT (default site root), JUST_US_GIT_REVISION (40 hex digits, baked
 * into the image), SITE_ORIGIN, WEB_DATABASE_URL (read-only role; also what the build reads).
 *
 * SITE_ORIGIN must be set: robots.txt and every sitemap URL are absolute on it (M2-15), so a release
 * built on the https://example.invalid fallback would tell crawlers to fetch another site. Only the
 * laptop stack, which has no public origin, passes --allow-fallback-origin.
 */
import { spawn } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import {
  blankToUndefined,
  type Clock,
  createLogger,
  isJustUsError,
  LOG_LEVELS,
  type Logger,
  systemClock,
} from '@just-us/shared';
import { z } from 'zod';
import { createBuildDatabase } from '../src/server/build-database.js';
import { DIGEST_SIGNUP_VARIABLE } from '../src/server/digest-signup-switch.js';
import { ReleaseBuildFailedError, ReleaseSanityError } from '../src/server/errors.js';
import { siteConfiguration } from '../src/server/site-configuration.js';
import { UNSET_SITE_ORIGIN } from '../src/server/site-origin.js';
import { loadWebEnvironment } from '../src/server/web-environment.js';
import { readDataVersion } from './site-release/data-version.js';
import {
  createNodeReleaseFilesystem,
  type ReleaseFilesystem,
} from './site-release/release-filesystem.js';
import {
  choosePrunableReleases,
  PARTIAL_RELEASE_SUFFIX,
  RELEASES_KEPT,
  releaseName,
} from './site-release/release-names.js';
import { decideRebuild, type RebuildDecision } from './site-release/release-plan.js';
import { checkReleaseSanity } from './site-release/release-sanity.js';

export const RELEASE_SITE_EXIT_CODES = { ok: 0, failure: 1, invalidUsage: 2 } as const;
export type ReleaseSiteExitCode =
  (typeof RELEASE_SITE_EXIT_CODES)[keyof typeof RELEASE_SITE_EXIT_CODES];

export const RELEASE_SITE_LOG_MESSAGE = 'site release finished' as const;
export const RELEASE_SITE_FAILED_LOG_MESSAGE = 'site release failed' as const;

export interface ReleaseSiteOptions {
  /** --site-root, default JUST_US_SITE_ROOT (/app/site in the container). */
  readonly siteRoot: string;
  /** --force: build even when held or unchanged (deploy). */
  readonly force: boolean;
  /** --keep, default RELEASES_KEPT. */
  readonly keep: number;
  /** JUST_US_GIT_REVISION. */
  readonly gitRevision: string;
  /** The resolved SITE_ORIGIN (example.invalid when unset). */
  readonly siteOrigin: string;
}

/** Injected edges, so tests can fake the build and the clock. */
export interface ReleaseSiteDependencies {
  readonly clock: Clock;
  readonly readDataVersion: () => Promise<number>;
  /** Builds into `outDirectory`; throws ReleaseBuildFailedError. */
  readonly buildSite: (outDirectory: string, siteOrigin: string) => Promise<void>;
  readonly filesystem: ReleaseFilesystem;
  readonly logger: Logger;
}

export type SiteReleaseOutcome =
  | { readonly kind: 'skipped'; readonly decision: Extract<RebuildDecision, { kind: 'skip' }> }
  | {
      readonly kind: 'released';
      readonly decision: Extract<RebuildDecision, { kind: 'build' }>;
      readonly releaseName: string;
      readonly htmlPageCount: number;
      readonly prunedReleases: readonly string[];
    };

/**
 * The release itself. Throws ReleaseBuildFailedError, ReleaseSanityError or
 * ReleaseManifestInvalidError; on any failure after the build started the partial directory is
 * removed and `current` is untouched.
 */
export async function performSiteRelease(
  options: ReleaseSiteOptions,
  dependencies: ReleaseSiteDependencies,
): Promise<SiteReleaseOutcome> {
  const { filesystem } = dependencies;
  const releasesDirectory = await filesystem.ensureReleasesDirectory(options.siteRoot);
  const currentName = await filesystem.readCurrentReleaseName(options.siteRoot);
  const current =
    currentName === undefined
      ? undefined
      : await filesystem.readManifest(join(releasesDirectory, currentName));
  const held = await filesystem.isHeld(options.siteRoot);
  const dataVersion = await dependencies.readDataVersion();
  const now = new Date(dependencies.clock.now());
  const decision = decideRebuild({
    current,
    held,
    force: options.force,
    dataVersion,
    gitRevision: options.gitRevision,
    siteOrigin: options.siteOrigin,
    now,
  });
  if (decision.kind === 'skip') {
    return { kind: 'skipped', decision };
  }

  const name = releaseName(now, options.gitRevision);
  await filesystem.removePartialReleases(options.siteRoot);
  const partialDirectory = join(releasesDirectory, `${name}${PARTIAL_RELEASE_SUFFIX}`);
  const finalDirectory = join(releasesDirectory, name);
  try {
    await dependencies.buildSite(partialDirectory, options.siteOrigin);
    const listing = await filesystem.listBuiltRelease(partialDirectory);
    const violations = checkReleaseSanity(listing, current);
    if (violations.length > 0) {
      throw new ReleaseSanityError(name, violations);
    }
    await filesystem.writeManifest(partialDirectory, {
      formatVersion: 1,
      releaseName: name,
      builtAt: now.toISOString(),
      gitRevision: options.gitRevision,
      siteOrigin: options.siteOrigin,
      dataVersion,
      htmlPageCount: listing.htmlPaths.length,
    });
    await filesystem.promote(partialDirectory, finalDirectory);
    await filesystem.swapCurrent(options.siteRoot, name);
    const prunable = choosePrunableReleases(
      await filesystem.listReleaseNames(options.siteRoot),
      name,
      options.keep,
    );
    await Promise.all(
      prunable.map((prunableName) =>
        filesystem.removeDirectory(join(releasesDirectory, prunableName)),
      ),
    );
    return {
      kind: 'released',
      decision,
      releaseName: name,
      htmlPageCount: listing.htmlPaths.length,
      prunedReleases: prunable,
    };
  } catch (error) {
    await filesystem.removeDirectory(partialDirectory);
    throw error;
  }
}

/** Runs one release and logs one line; failures are logged with their code and exit 1. */
export async function runReleaseSite(
  options: ReleaseSiteOptions,
  dependencies: ReleaseSiteDependencies,
): Promise<ReleaseSiteExitCode> {
  const startedAt = dependencies.clock.now();
  try {
    const outcome = await performSiteRelease(options, dependencies);
    if (outcome.kind === 'skipped') {
      dependencies.logger.info(
        { decision: outcome.decision.kind, reason: outcome.decision.reason },
        RELEASE_SITE_LOG_MESSAGE,
      );
    } else {
      dependencies.logger.info(
        {
          decision: outcome.decision.kind,
          reason: outcome.decision.reason,
          releaseName: outcome.releaseName,
          durationMs: dependencies.clock.now() - startedAt,
          htmlPageCount: outcome.htmlPageCount,
          prunedReleases: outcome.prunedReleases,
        },
        RELEASE_SITE_LOG_MESSAGE,
      );
    }
    return RELEASE_SITE_EXIT_CODES.ok;
  } catch (error) {
    dependencies.logger.error(
      {
        err: error,
        code: isJustUsError(error) ? error.code : undefined,
        durationMs: dependencies.clock.now() - startedAt,
      },
      RELEASE_SITE_FAILED_LOG_MESSAGE,
    );
    return RELEASE_SITE_EXIT_CODES.failure;
  }
}

const releaseSiteArgumentsSchema = z
  .object({
    'site-root': z.string().min(1).optional(),
    force: z.boolean().default(false),
    keep: z.coerce.number().int().min(1).max(100).default(RELEASES_KEPT),
    'allow-fallback-origin': z.boolean().default(false),
  })
  .strict();

const releaseSiteEnvironmentSchema = z.object({
  JUST_US_SITE_ROOT: z.preprocess(blankToUndefined, z.string().optional()),
  JUST_US_GIT_REVISION: z
    .string({ error: 'JUST_US_GIT_REVISION must be set (the jobs image bakes it in)' })
    .regex(/^[0-9a-f]{40}$/, 'JUST_US_GIT_REVISION must be 40 lower-case hex digits'),
  SITE_ORIGIN: z.string().optional(),
  LOG_LEVEL: z.preprocess(blankToUndefined, z.enum(LOG_LEVELS).default('info')),
});

export type ParsedReleaseSiteInvocation =
  | {
      readonly kind: 'ok';
      readonly options: ReleaseSiteOptions;
      readonly logLevel: (typeof LOG_LEVELS)[number];
    }
  | { readonly kind: 'invalid-usage'; readonly problem: string };

export const RELEASE_SITE_USAGE =
  'usage: release-site [--site-root <dir>] [--force] [--keep <n>] [--allow-fallback-origin]' as const;

/** The refusal when SITE_ORIGIN resolves to the fallback and the flag is absent. */
export const FALLBACK_ORIGIN_PROBLEM = `SITE_ORIGIN is unset, so robots.txt and the sitemap would point at ${UNSET_SITE_ORIGIN}; set SITE_ORIGIN (just-us-set-site-address) or, on a laptop stack only, pass --allow-fallback-origin`;

/**
 * Pure: argv (after the script) and the environment → options, or the usage problem. Throws
 * SiteOriginInvalidError for a malformed SITE_ORIGIN (a configuration error, not usage). An unset
 * SITE_ORIGIN (the example.invalid fallback) is refused unless --allow-fallback-origin is given.
 */
export function parseReleaseSiteInvocation(
  argv: readonly string[],
  environment: Readonly<Record<string, string | undefined>>,
): ParsedReleaseSiteInvocation {
  let values: Record<string, unknown>;
  try {
    values = parseArgs({
      args: [...argv],
      options: {
        'site-root': { type: 'string' },
        force: { type: 'boolean' },
        keep: { type: 'string' },
        'allow-fallback-origin': { type: 'boolean' },
      },
      strict: true,
      allowPositionals: false,
    }).values;
  } catch (error) {
    return {
      kind: 'invalid-usage',
      problem: error instanceof Error ? error.message : String(error),
    };
  }
  const parsedArguments = releaseSiteArgumentsSchema.safeParse(values);
  if (!parsedArguments.success) {
    return {
      kind: 'invalid-usage',
      problem: parsedArguments.error.issues.map((issue) => issue.message).join('; '),
    };
  }
  const parsedEnvironment = releaseSiteEnvironmentSchema.safeParse(environment);
  if (!parsedEnvironment.success) {
    return {
      kind: 'invalid-usage',
      problem: parsedEnvironment.error.issues.map((issue) => issue.message).join('; '),
    };
  }
  const siteRoot = parsedArguments.data['site-root'] ?? parsedEnvironment.data.JUST_US_SITE_ROOT;
  if (siteRoot === undefined) {
    return { kind: 'invalid-usage', problem: 'give --site-root or set JUST_US_SITE_ROOT' };
  }
  const siteOrigin = siteConfiguration(parsedEnvironment.data.SITE_ORIGIN).site;
  if (siteOrigin === UNSET_SITE_ORIGIN && !parsedArguments.data['allow-fallback-origin']) {
    return { kind: 'invalid-usage', problem: FALLBACK_ORIGIN_PROBLEM };
  }
  return {
    kind: 'ok',
    options: {
      // Absolute: the build runs with packages/web as its working directory.
      siteRoot: resolve(siteRoot),
      force: parsedArguments.data.force,
      keep: parsedArguments.data.keep,
      gitRevision: parsedEnvironment.data.JUST_US_GIT_REVISION,
      siteOrigin,
    },
    logLevel: parsedEnvironment.data.LOG_LEVEL,
  };
}

const WEB_PACKAGE_ROOT = fileURLToPath(new URL('..', import.meta.url));
/** astro's bin script (not in its package exports, so resolved from the installed package.json). */
const ASTRO_CLI = join(
  dirname(fileURLToPath(import.meta.resolve('astro/package.json'))),
  'bin',
  'astro.mjs',
);
/** What the build may see: never the owner's DATABASE_URL or an API key. */
const BUILD_ENVIRONMENT_VARIABLES = [
  'PATH',
  'HOME',
  'NODE_OPTIONS',
  'WEB_DATABASE_URL',
  'LOG_LEVEL',
  // M4-01: whether this release offers the digest sign-up.
  DIGEST_SIGNUP_VARIABLE,
] as const;

/** `astro build --outDir <abs>` as a child process; its output streams to this process's own. */
export function buildSiteWithAstro(outDirectory: string, siteOrigin: string): Promise<void> {
  const environment: Record<string, string> = {
    ASTRO_TELEMETRY_DISABLED: '1',
    SITE_ORIGIN: siteOrigin,
  };
  for (const name of BUILD_ENVIRONMENT_VARIABLES) {
    const value = process.env[name];
    if (value !== undefined) {
      environment[name] = value;
    }
  }
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [ASTRO_CLI, 'build', '--outDir', outDirectory], {
      cwd: WEB_PACKAGE_ROOT,
      env: environment,
      // stdout too goes to stderr: this process's stdout carries only its own JSON log line.
      stdio: ['ignore', process.stderr, process.stderr],
    });
    child.once('error', reject);
    child.once('exit', (code, signal) => {
      if (code === 0) {
        resolve();
      } else {
        reject(new ReleaseBuildFailedError(code, signal));
      }
    });
  });
}

async function main(): Promise<void> {
  const invocation = parseReleaseSiteInvocation(process.argv.slice(2), process.env);
  if (invocation.kind === 'invalid-usage') {
    console.error(`release-site: ${invocation.problem}\n${RELEASE_SITE_USAGE}`);
    process.exitCode = RELEASE_SITE_EXIT_CODES.invalidUsage;
    return;
  }
  const logger = createLogger({ level: invocation.logLevel });
  const database = createBuildDatabase(loadWebEnvironment());
  process.exitCode = await runReleaseSite(invocation.options, {
    clock: systemClock,
    readDataVersion: async () => readDataVersion(await database),
    buildSite: buildSiteWithAstro,
    filesystem: createNodeReleaseFilesystem(),
    logger,
  });
}

const isDirectRun = process.argv[1]?.endsWith('release-site.ts') === true;
if (isDirectRun) {
  main().catch((error: unknown) => {
    console.error(
      isJustUsError(error)
        ? `${error.code}: ${error.message}`
        : error instanceof Error
          ? error.stack
          : String(error),
    );
    process.exitCode = RELEASE_SITE_EXIT_CODES.failure;
  });
}
