/**
 * `ingest qa` (card M1-08): the data-quality report over the ingested data, read in one read-only
 * snapshot. Never calls a source and never writes.
 *
 *   just qa            the text report on stdout
 *   just qa --json     one JSON document on stdout (logs go to stderr)
 *
 * Exit codes: 0 no check failed · 1 an unexpected error (the database is unreachable, say) · 2 invalid
 * usage or configuration · 3 a check failed.
 */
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
import { collectQaReport } from '../qa/collect-qa-report.js';
import { hasFailingCheck } from '../qa/evaluate-qa-checks.js';
import { renderQaReport } from '../qa/render-qa-report.js';

/** Process exit codes of `ingest qa`. */
export const QA_EXIT_CODES = { ok: 0, failure: 1, invalidUsage: 2, checksFailed: 3 } as const;
/** One of {@link QA_EXIT_CODES}. */
export type QaExitCode = (typeof QA_EXIT_CODES)[keyof typeof QA_EXIT_CODES];

/** Test and wiring seams; production uses the defaults. */
export interface QaCommandOverrides {
  readonly loadEnv?: (() => Env) | undefined;
  readonly clock?: Clock | undefined;
  readonly writeStdout?: ((text: string) => void) | undefined;
}

/** The key under which the action hands over arguments commander did not recognise. */
const UNEXPECTED_ARGUMENTS_KEY = 'unexpectedArguments';

/** `--json` is the only option; anything else is a usage error. */
const qaOptionsSchema = z.object({ json: z.boolean().optional() }).strict();

function describeUsageProblem(rawOptions: unknown, error: z.ZodError): string {
  const unexpected =
    typeof rawOptions === 'object' && rawOptions !== null && UNEXPECTED_ARGUMENTS_KEY in rawOptions
      ? rawOptions[UNEXPECTED_ARGUMENTS_KEY]
      : undefined;
  if (Array.isArray(unexpected) && unexpected.length > 0) {
    return `ingest qa: unknown arguments: ${unexpected.map(String).join(' ')} (the only option is --json)`;
  }
  return `ingest qa: invalid options: ${error.issues.map((issue) => issue.message).join('; ')} (the only option is --json)`;
}

function readEnv(overrides: QaCommandOverrides): Env | undefined {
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

function describeError(error: unknown): string {
  if (isJustUsError(error)) {
    return `${error.code}: ${error.message}`;
  }
  return error instanceof Error ? error.message : String(error);
}

/**
 * Validates the options (no I/O before that), loads the environment (only DATABASE_URL is needed),
 * collects the report in one read-only snapshot, and writes the text or `--json` to stdout. Returns
 * 0 when no check fails, 3 when one does, 2 for invalid usage or configuration, 1 for an unexpected
 * error (printed as `ingest qa failed: …`).
 */
export async function runQaCommand(
  rawOptions: unknown,
  overrides: QaCommandOverrides = {},
): Promise<QaExitCode> {
  const parsed = qaOptionsSchema.safeParse(rawOptions ?? {});
  if (!parsed.success) {
    console.error(describeUsageProblem(rawOptions, parsed.error));
    return QA_EXIT_CODES.invalidUsage;
  }
  const env = readEnv(overrides);
  if (env === undefined) {
    return QA_EXIT_CODES.invalidUsage;
  }
  const logger = createLogger({
    level: env.LOG_LEVEL,
    stream: 'stderr',
    bindings: { component: 'ingest', command: 'qa' },
  });
  const handle = createDatabase({ connectionString: env.DATABASE_URL.reveal() });
  handle.pool.on('error', (error) =>
    logger.error({ err: error }, 'Idle database connection failed'),
  );
  const writeStdout = overrides.writeStdout ?? ((text: string) => process.stdout.write(text));
  try {
    const report = await collectQaReport({ db: handle.db, clock: overrides.clock ?? systemClock });
    writeStdout(
      parsed.data.json === true ? `${JSON.stringify(report, null, 2)}\n` : renderQaReport(report),
    );
    return hasFailingCheck(report.checks) ? QA_EXIT_CODES.checksFailed : QA_EXIT_CODES.ok;
  } catch (error) {
    logger.error({ err: error }, 'ingest qa failed');
    console.error(`ingest qa failed: ${describeError(error)}`);
    return QA_EXIT_CODES.failure;
  } finally {
    await handle.close();
  }
}

/** Registers the `qa` subcommand. Unknown options and arguments reach runQaCommand as a usage error. */
export function registerQaCommand(program: Command, overrides: QaCommandOverrides = {}): void {
  program
    .command('qa')
    .description(
      'Data-quality report over the ingested data (read-only; exit 3 when a check fails)',
    )
    .option('--json', 'print the report as one JSON document on stdout')
    .allowUnknownOption()
    .allowExcessArguments()
    .action(async (options: unknown, command: Command) => {
      const bag = typeof options === 'object' && options !== null ? options : {};
      process.exitCode = await runQaCommand(
        command.args.length > 0 ? { ...bag, [UNEXPECTED_ARGUMENTS_KEY]: command.args } : bag,
        overrides,
      );
    });
}
