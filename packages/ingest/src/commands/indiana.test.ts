import { Command } from 'commander';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { registerIndianaCommand, runIndianaCommand } from './indiana.js';

/** A syntactically valid URL; these runs stop before connecting to it. */
const UNREACHABLE_DATABASE = 'postgres://nobody:nothing@127.0.0.1:1/never_test';

describe('ingest indiana command', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('registers the flags of design §7.2', () => {
    const program = new Command('ingest');
    registerIndianaCommand(program);
    const indiana = program.commands.find((command) => command.name() === 'indiana');
    expect(indiana?.options.map((option) => option.long)).toEqual([
      '--session',
      '--since',
      '--full',
      '--from-bulk',
      '--bill',
      '--dry-run',
      '--record-fixtures',
    ]);
  });

  it('rejects mutually exclusive flags with exit 1 before reading the environment', async () => {
    const printed = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const exitCode = await runIndianaCommand({ full: true, bill: ['HB 1001'] }, {});
    expect(exitCode).toBe(1);
    expect(printed.mock.calls.flat().join('\n')).toMatch(
      /OPENSTATES_INVALID_OPTIONS: .*--full, --bill are mutually exclusive/,
    );
  });

  it('stops with exit 1 and names the missing key before touching the database', async () => {
    const printed = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const exitCode = await runIndianaCommand(
      { full: true },
      { DATABASE_URL: UNREACHABLE_DATABASE },
    );
    expect(exitCode).toBe(1);
    expect(printed.mock.calls.flat().join('\n')).toMatch(
      /^OPENSTATES_API_KEY_MISSING: OPENSTATES_API_KEY is not set/,
    );
  });

  it('reports an invalid environment with exit 1', async () => {
    const printed = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    expect(await runIndianaCommand({}, { DATABASE_URL: 'not a url' })).toBe(1);
    expect(printed.mock.calls.flat().join('\n')).toMatch(/DATABASE_URL/);
  });
});
