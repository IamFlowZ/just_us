import type { Command } from 'commander';

export const FEDERAL_NOT_IMPLEMENTED_EXIT_CODE = 2;

/** Registers the `federal` subcommand. Replaced by card M1-04. */
export function registerFederalCommand(program: Command): void {
  program
    .command('federal')
    .description('Federal ingest: Indiana delegation, bills, House and Senate roll calls')
    .allowUnknownOption()
    .action(() => {
      console.error('ingest federal: not implemented yet (card M1-04)');
      process.exitCode = FEDERAL_NOT_IMPLEMENTED_EXIT_CODE;
    });
}
