/**
 * `ingest` command-line entry point. Each subcommand lives in its own module under ./commands so
 * that the cards implementing them (M1-04 federal, M1-06 indiana, M1-08 qa) never edit the same file.
 */
import { Command } from 'commander';
import { registerDigestCommand } from './commands/digest.js';
import { registerFederalCommand } from './commands/federal.js';
import { registerFoldPageViewsCommand } from './commands/fold-page-views.js';
import { registerIndianaCommand } from './commands/indiana.js';
import { registerIndianaTermHistoryCommand } from './commands/indiana-term-history.js';
import { registerQaCommand } from './commands/qa.js';
import { registerRepairLatestActionsCommand } from './commands/repair-latest-actions.js';

export function buildProgram(): Command {
  const program = new Command('ingest').description(
    'Ingest legislative data from Congress.gov, senate.gov, and Open States into Postgres.',
  );
  registerDigestCommand(program);
  registerFederalCommand(program);
  registerFoldPageViewsCommand(program);
  registerIndianaCommand(program);
  registerIndianaTermHistoryCommand(program);
  registerQaCommand(program);
  registerRepairLatestActionsCommand(program);
  return program;
}

const isDirectRun = process.argv[1] !== undefined && process.argv[1].endsWith('cli.ts');
if (isDirectRun) {
  buildProgram()
    .parseAsync(process.argv)
    .catch((error: unknown) => {
      console.error(error instanceof Error ? error.message : String(error));
      process.exitCode = 1;
    });
}
