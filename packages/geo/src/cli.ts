/**
 * `just lookup` entry point: argv → arguments → env, logger, HTTP client, database →
 * runLookupCommand → exit code. Wiring only; every decision lives in command/. `--help` and usage
 * problems are answered before .env is read, so they work without one.
 */
import { createDatabase } from '@just-us/db';
import {
  createHttpClient,
  createLogger,
  type Env,
  EnvValidationError,
  loadEnv,
  scrubStreetAddresses,
  systemClock,
} from '@just-us/shared';
import { LOOKUP_USAGE, parseLookupArguments } from './command/lookup-arguments.js';
import { LOOKUP_EXIT_CODES, type LookupExitCode } from './command/lookup-exit-codes.js';
import { renderArgumentsProblemText } from './command/render-lookup-report.js';
import { runLookupCommand } from './command/run-lookup-command.js';

function loadEnvOrReport(): Env | undefined {
  try {
    return loadEnv();
  } catch (error) {
    if (error instanceof EnvValidationError) {
      // Names the variables, never their values.
      process.stderr.write(`${error.message}\n`);
      return undefined;
    }
    throw error;
  }
}

/** Runs `lookup` for `argv` (the words after the script path) and returns the exit code. */
export async function runLookupCli(argv: ReadonlyArray<string>): Promise<LookupExitCode> {
  const parsed = parseLookupArguments(argv);
  if (!parsed.ok) {
    if (parsed.error.kind === 'help') {
      process.stdout.write(`${LOOKUP_USAGE}\n`);
      // Asking for help is a successful run.
      return LOOKUP_EXIT_CODES.resolved;
    }
    process.stderr.write(renderArgumentsProblemText(parsed.error));
    return LOOKUP_EXIT_CODES.usage;
  }
  const env = loadEnvOrReport();
  if (env === undefined) {
    return LOOKUP_EXIT_CODES.failure;
  }
  // stderr, so `--json` output on stdout stays one clean document.
  const logger = createLogger({
    level: env.LOG_LEVEL,
    stream: 'stderr',
    bindings: { component: 'lookup' },
  });
  const http = createHttpClient({ logger });
  // The pool connects lazily: a miss never opens a connection.
  const database = createDatabase({ connectionString: env.DATABASE_URL.reveal() });
  const interruption = new AbortController();
  // The first Ctrl-C aborts the run (exit 130): during the Census call it aborts the request; after
  // the Census answered, the current database query finishes and the run stops before any output
  // (GEO_LOOKUP_INTERRUPTED). A second Ctrl-C gets Node's default exit.
  const onInterrupt = (): void => interruption.abort();
  process.once('SIGINT', onInterrupt);
  try {
    return await runLookupCommand(
      {
        http,
        db: database.db,
        clock: systemClock,
        logger,
        writeStdout: (text: string): void => {
          process.stdout.write(text);
        },
        writeStderr: (text: string): void => {
          process.stderr.write(text);
        },
      },
      parsed.value,
      interruption.signal,
    );
  } finally {
    process.removeListener('SIGINT', onInterrupt);
    await database.close();
  }
}

const isDirectRun = process.argv[1]?.endsWith('cli.ts') === true;
if (isDirectRun) {
  // exitCode, not process.exit(): the synchronous log streams drain before Node exits.
  runLookupCli(process.argv.slice(2)).then(
    (exitCode) => {
      process.exitCode = exitCode;
    },
    (error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      console.error(`lookup failed: ${scrubStreetAddresses(message)}`);
      process.exitCode = LOOKUP_EXIT_CODES.failure;
    },
  );
}
