import type { Command } from 'commander';

export const INDIANA_NOT_IMPLEMENTED_EXIT_CODE = 2;

/** Registers the `indiana` subcommand. Replaced by card M1-06. */
export function registerIndianaCommand(program: Command): void {
  program
    .command('indiana')
    .description('Indiana ingest from Open States')
    .allowUnknownOption()
    .action(() => {
      console.error('ingest indiana: not implemented yet (card M1-06)');
      process.exitCode = INDIANA_NOT_IMPLEMENTED_EXIT_CODE;
    });
}
