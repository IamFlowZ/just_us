/**
 * `ingest repair-latest-actions` (M2-18 U1): the one-time backfill that makes every bill's
 * `latest_action_on` / `latest_action_text` equal its newest live action under its source's rule
 * (the same SQL the loaders run per bill and QA's `latest-action-drift` reads). Database only: no
 * source is called and no `ingest_runs` row is written.
 *
 *   just ingest repair-latest-actions --dry-run          count drift, write nothing
 *   just ingest repair-latest-actions                    repair both sources
 *   just ingest repair-latest-actions --source openstates
 *
 * It holds the run-level advisory lock of each source it repairs, so no bill load can commit a new
 * action set between its read and its write (under READ COMMITTED the `UPDATE … FROM (subquery)`
 * re-checks the target row, not the subquery).
 *
 * Exit codes: 0 ok · 1 failure, or an ingest of that source is running · 2 invalid usage or configuration.
 */
import {
  createDatabase,
  type DatabaseHandle,
  readLatestActionDrift,
  recomputeLatestActions,
  withTransaction,
} from '@just-us/db';
import {
  createLogger,
  type Env,
  EnvValidationError,
  isJustUsError,
  type Logger,
  loadEnv,
} from '@just-us/shared';
import type { Command } from 'commander';
import { z } from 'zod';
import { withTryAdvisoryLock } from '../common/advisory-lock.js';
import {
  BILL_SOURCES,
  type BillSource,
  LATEST_ACTION_TIE_BREAK_BY_SOURCE,
} from '../common/latest-action-rule.js';
import { FEDERAL_INGEST_ADVISORY_LOCK_KEY } from '../federal/run-federal-ingest.js';
import { INDIANA_INGEST_ADVISORY_LOCK_KEY } from '../indiana/command/run-indiana-ingest.js';

/** `ingest repair-latest-actions [--source openstates|congress_gov] [--dry-run]`. Exit 0 ok · 1 failure or a run in progress · 2 usage. */
export const REPAIR_EXIT_CODES = { ok: 0, failure: 1, invalidUsage: 2 } as const;
/** One of {@link REPAIR_EXIT_CODES}. */
export type RepairExitCode = (typeof REPAIR_EXIT_CODES)[keyof typeof REPAIR_EXIT_CODES];

/** The options; anything else is a usage error. */
export const repairLatestActionsOptionsSchema = z
  .object({ source: z.enum(BILL_SOURCES).optional(), dryRun: z.boolean().optional() })
  .strict();

/** How many drifted slugs a dry run names per source. */
export const REPAIR_EXAMPLE_LIMIT = 5;

/** The run lock each source's ingest holds; the repair takes the same ones, in BILL_SOURCES order. */
const RUN_LOCK_KEY_BY_SOURCE: Readonly<Record<BillSource, number>> = {
  openstates: INDIANA_INGEST_ADVISORY_LOCK_KEY,
  congress_gov: FEDERAL_INGEST_ADVISORY_LOCK_KEY,
};

/** One source's line of the report. */
export interface RepairLatestActionsSourceReport {
  readonly source: BillSource;
  readonly billsWithLiveActions: number;
  /** Bills whose latest action differs from the rule (read before any write; on a real run, = changed). */
  readonly drifted: number;
  /** Bills rewritten (always 0 on a dry run). */
  readonly changed: number;
  readonly exampleSlugs: readonly string[];
}

/** What the command did. */
export interface RepairLatestActionsReport {
  readonly dryRun: boolean;
  readonly sources: readonly RepairLatestActionsSourceReport[];
}

/** Test and wiring seams; production uses the defaults. */
export interface RepairLatestActionsOverrides {
  readonly loadEnv?: (() => Env) | undefined;
  readonly writeStderr?: ((text: string) => void) | undefined;
}

const USAGE = 'usage: ingest repair-latest-actions [--source openstates|congress_gov] [--dry-run]';
const UNEXPECTED_ARGUMENTS_KEY = 'unexpectedArguments';

function describeUsageProblem(rawOptions: unknown, error: z.ZodError): string {
  const unexpected =
    typeof rawOptions === 'object' && rawOptions !== null && UNEXPECTED_ARGUMENTS_KEY in rawOptions
      ? rawOptions[UNEXPECTED_ARGUMENTS_KEY]
      : undefined;
  if (Array.isArray(unexpected) && unexpected.length > 0) {
    return `ingest repair-latest-actions: unknown arguments: ${unexpected.map(String).join(' ')}\n${USAGE}`;
  }
  return `ingest repair-latest-actions: invalid options: ${error.issues.map((issue) => issue.message).join('; ')}\n${USAGE}`;
}

function describeError(error: unknown): string {
  if (isJustUsError(error)) {
    return `${error.code}: ${error.message}`;
  }
  return error instanceof Error ? error.message : String(error);
}

/** Pure: the stderr line for one source. */
export function formatRepairLine(dryRun: boolean, line: RepairLatestActionsSourceReport): string {
  const examples = line.exampleSlugs.length > 0 ? ` (${line.exampleSlugs.join(', ')}, …)` : '';
  const outcome = dryRun
    ? `${line.drifted} drifted${examples} (dry run: nothing written)`
    : `${line.changed} changed${examples}`;
  return `repair-latest-actions: ${line.source}: ${line.billsWithLiveActions} bills with live actions, ${outcome}\n`;
}

async function repairSource(
  handle: DatabaseHandle,
  source: BillSource,
  dryRun: boolean,
): Promise<RepairLatestActionsSourceReport> {
  const tieBreak = LATEST_ACTION_TIE_BREAK_BY_SOURCE[source];
  const scope = { kind: 'source', source } as const;
  const drift = await readLatestActionDrift(handle.db, {
    tieBreak,
    scope,
    exampleLimit: REPAIR_EXAMPLE_LIMIT,
  });
  if (dryRun) {
    return { source, ...drift, changed: 0 };
  }
  const recompute = await withTransaction(handle.db, (transaction) =>
    recomputeLatestActions(transaction, { tieBreak, scope }),
  );
  return {
    source,
    billsWithLiveActions: recompute.billsWithLiveActions,
    drifted: drift.drifted,
    changed: recompute.changed,
    exampleSlugs: drift.exampleSlugs,
  };
}

/** Runs `work` holding the run locks of `sources`, nested in BILL_SOURCES order. */
async function withRunLocks<Result>(
  handle: DatabaseHandle,
  sources: readonly BillSource[],
  work: () => Promise<Result>,
  logger: Logger | undefined,
): Promise<Result> {
  return sources.reduceRight<() => Promise<Result>>(
    (inner, source) => () =>
      withTryAdvisoryLock(handle.pool, RUN_LOCK_KEY_BY_SOURCE[source], inner, { logger }),
    work,
  )();
}

/** The repair itself, on an open database. Exported for tests. */
export async function repairLatestActions(
  handle: DatabaseHandle,
  options: {
    readonly sources: readonly BillSource[];
    readonly dryRun: boolean;
    readonly logger?: Logger | undefined;
  },
): Promise<RepairLatestActionsReport> {
  const sources = BILL_SOURCES.filter((source) => options.sources.includes(source));
  return withRunLocks(
    handle,
    sources,
    async () => {
      const reports: RepairLatestActionsSourceReport[] = [];
      for (const source of sources) {
        reports.push(await repairSource(handle, source, options.dryRun));
      }
      return { dryRun: options.dryRun, sources: reports };
    },
    options.logger,
  );
}

function logReport(logger: Logger, report: RepairLatestActionsReport): void {
  logger.info(
    {
      dryRun: report.dryRun,
      sources: report.sources.map(({ source, billsWithLiveActions, drifted, changed }) => ({
        source,
        billsWithLiveActions,
        drifted,
        changed,
      })),
    },
    'Latest actions repaired',
  );
}

/**
 * Validates the options (no I/O before that), loads the environment (only DATABASE_URL), repairs
 * under the run locks, and prints one line per source to stderr. Returns an exit code.
 */
export async function runRepairLatestActionsCommand(
  rawOptions: unknown,
  overrides: RepairLatestActionsOverrides = {},
): Promise<RepairExitCode> {
  const parsed = repairLatestActionsOptionsSchema.safeParse(rawOptions ?? {});
  if (!parsed.success) {
    console.error(describeUsageProblem(rawOptions, parsed.error));
    return REPAIR_EXIT_CODES.invalidUsage;
  }
  let env: Env;
  try {
    env = (overrides.loadEnv ?? loadEnv)();
  } catch (error) {
    if (error instanceof EnvValidationError) {
      console.error(error.message);
      return REPAIR_EXIT_CODES.invalidUsage;
    }
    throw error;
  }
  const logger = createLogger({
    level: env.LOG_LEVEL,
    stream: 'stderr',
    bindings: { component: 'ingest', command: 'repair-latest-actions' },
  });
  const writeStderr = overrides.writeStderr ?? ((text: string) => process.stderr.write(text));
  const handle = createDatabase({ connectionString: env.DATABASE_URL.reveal() });
  handle.pool.on('error', (error) =>
    logger.error({ err: error }, 'Idle database connection failed'),
  );
  const dryRun = parsed.data.dryRun === true;
  try {
    const report = await repairLatestActions(handle, {
      sources: parsed.data.source === undefined ? BILL_SOURCES : [parsed.data.source],
      dryRun,
      logger,
    });
    for (const line of report.sources) {
      writeStderr(formatRepairLine(dryRun, line));
    }
    logReport(logger, report);
    return REPAIR_EXIT_CODES.ok;
  } catch (error) {
    logger.error({ err: error }, 'ingest repair-latest-actions failed');
    console.error(`ingest repair-latest-actions failed: ${describeError(error)}`);
    return REPAIR_EXIT_CODES.failure;
  } finally {
    await handle.close();
  }
}

/** Registers `repair-latest-actions`. Unknown options and arguments reach the command as a usage error. */
export function registerRepairLatestActionsCommand(
  program: Command,
  overrides: RepairLatestActionsOverrides = {},
): void {
  program
    .command('repair-latest-actions')
    .description(
      "Make every bill's latest action its newest live action (database only; --dry-run counts drift)",
    )
    .option('--source <source>', `only one source: ${BILL_SOURCES.join(' or ')}`)
    .option('--dry-run', 'count drifted bills and write nothing')
    .allowUnknownOption()
    .allowExcessArguments()
    .action(async (options: unknown, command: Command) => {
      const bag = typeof options === 'object' && options !== null ? options : {};
      process.exitCode = await runRepairLatestActionsCommand(
        command.args.length > 0 ? { ...bag, [UNEXPECTED_ARGUMENTS_KEY]: command.args } : bag,
        overrides,
      );
    });
}
