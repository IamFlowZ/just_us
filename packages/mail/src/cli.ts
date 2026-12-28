/**
 * The mail jobs' entry point (`just-us-job sends-reconcile | subscriber-purge | subscriber-delete`).
 * Wiring only: arguments → environment → database, HTTP client → runMailCommand → exit code.
 */
import { createInterface } from 'node:readline';
import { createDatabase } from '@just-us/db';
import {
  createHttpClient,
  createLogger,
  isJustUsError,
  loadEnvironment,
  systemClock,
} from '@just-us/shared';
import { mailJobEnvironmentSchema, toPostmarkStreamIds } from './command/mail-job-environment.js';
import {
  MAIL_EXIT_CODES,
  MAIL_USAGE,
  type MailExitCode,
  parseMailCommand,
  runMailCommand,
} from './command/run-mail-command.js';
import { createPostmarkApi } from './postmark/postmark-api.js';

const MAX_DATABASE_CONNECTIONS = 2;

/** The first line of standard input; empty when it ends without one. The prompt goes to stderr. */
async function readAddressLine(prompt: string): Promise<string> {
  process.stderr.write(prompt);
  const lines = createInterface({ input: process.stdin, crlfDelay: Number.POSITIVE_INFINITY });
  try {
    for await (const line of lines) {
      return line;
    }
    return '';
  } finally {
    lines.close();
    process.stdin.destroy();
  }
}

async function main(argv: readonly string[]): Promise<MailExitCode> {
  const command = parseMailCommand(argv);
  if (command === null) {
    console.error(MAIL_USAGE);
    return MAIL_EXIT_CODES.usage;
  }
  const environment = loadEnvironment(mailJobEnvironmentSchema);
  const logger = createLogger({
    level: environment.LOG_LEVEL,
    bindings: { component: 'mail-jobs', command },
  });
  const serverToken = environment.POSTMARK_SERVER_TOKEN;
  const database = createDatabase({
    connectionString: environment.DATABASE_URL.reveal(),
    maxConnections: MAX_DATABASE_CONNECTIONS,
  });
  try {
    return await runMailCommand(command, {
      db: database.db,
      api:
        serverToken === undefined
          ? null
          : createPostmarkApi({
              http: createHttpClient({ logger }),
              serverToken,
              streamIds: toPostmarkStreamIds(environment.POSTMARK_BROADCAST_STREAM),
            }),
      isMessageSearchVerified: environment.POSTMARK_SEARCH_VERIFIED,
      clock: systemClock,
      logger,
      readAddressLine,
      writeLine: (line) => process.stdout.write(`${line}\n`),
    });
  } finally {
    await database.close();
  }
}

main(process.argv.slice(2)).then(
  (exitCode) => {
    process.exitCode = exitCode;
  },
  (error: unknown) => {
    // Our own errors are log-safe by contract. A foreign one is named only: its message may quote input.
    console.error(
      isJustUsError(error)
        ? `${error.code}: ${error.message}`
        : `mail job failed: ${error instanceof Error ? error.name : 'non-error'}`,
    );
    process.exitCode = MAIL_EXIT_CODES.failure;
  },
);
