import type { Command } from 'commander';

export const QA_NOT_IMPLEMENTED_EXIT_CODE = 2;

/** Registers the `qa` subcommand. Replaced by card M1-08. */
export function registerQaCommand(program: Command): void {
  program
    .command('qa')
    .description('Data-quality report over the ingested data')
    .allowUnknownOption()
    .action(() => {
      console.error('ingest qa: not implemented yet (card M1-08)');
      process.exitCode = QA_NOT_IMPLEMENTED_EXIT_CODE;
    });
}
