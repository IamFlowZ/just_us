import { Command } from 'commander';
import { describe, expect, it } from 'vitest';
import { registerFederalCommand } from './federal.js';

describe('registerFederalCommand', () => {
  it('registers the federal subcommand with its flags', () => {
    const program = new Command('ingest');
    registerFederalCommand(program);
    const federal = program.commands.find((command) => command.name() === 'federal');
    expect(federal?.options.map((option) => option.long)).toEqual([
      '--congress',
      '--since',
      '--only',
      '--hydrate',
      '--max-vanished',
      '--allow-stale-menu',
      '--rate',
      '--refresh',
      '--dry-run',
    ]);
  });

  it('parses a bare --hydrate as true and a value as a string', () => {
    const program = new Command('ingest').exitOverride();
    registerFederalCommand(program);
    const federal = program.commands.find((command) => command.name() === 'federal');
    federal?.action(() => undefined);
    program.parse(['node', 'ingest', 'federal', '--hydrate', '--dry-run'], { from: 'node' });
    expect(federal?.opts()).toEqual({ hydrate: true, dryRun: true });
    program.parse(
      ['node', 'ingest', 'federal', '--hydrate', '12', '--only', 'bills', '--congress', '119'],
      { from: 'node' },
    );
    expect(federal?.opts()).toMatchObject({ hydrate: '12', only: 'bills', congress: '119' });
  });
});
