import { describe, expect, it } from 'vitest';
import { buildProgram } from './cli.js';

describe('ingest cli', () => {
  it('registers one subcommand per card-owned module', () => {
    const names = buildProgram()
      .commands.map((command) => command.name())
      .sort();
    expect(names).toEqual([
      'digest',
      'federal',
      'fold-page-views',
      'indiana',
      'indiana-term-history',
      'qa',
      'repair-latest-actions',
    ]);
  });
});
