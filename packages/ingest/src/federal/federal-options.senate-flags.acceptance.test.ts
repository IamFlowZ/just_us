/**
 * M1-08 AC11 (tester): the `ingest federal` overrides for a refused Senate menu, derived from design
 * §3.4 and §7. `--max-vanished <n>` must be a non-negative integer; `--allow-stale-menu` is a flag;
 * both need the votes step (`--only` absent or `votes`); every problem is reported at once, and
 * nothing is read from the environment or the network before the flags validate.
 */
import { Command } from 'commander';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { registerFederalCommand, runFederalCommand } from '../commands/federal.js';
import type { InvalidIngestArgumentError } from '../common/errors.js';
import { parseFederalOptions } from './federal-options.js';

const NOW = new Date('2026-10-02T12:00:00Z');

function issueOptions(raw: unknown): readonly string[] {
  const result = parseFederalOptions(raw, NOW);
  if (result.ok) {
    throw new Error(`expected invalid options, got ${JSON.stringify(result.value)}`);
  }
  const error: InvalidIngestArgumentError = result.error;
  return error.issues.map((issue) => issue.option);
}

describe('--max-vanished <n>', () => {
  it.each([
    ['0', 0],
    ['1', 1],
    ['5', 5],
    ['6', 6],
    [' 7 ', 7],
    ['0000012', 12],
    ['9007199254740991', Number.MAX_SAFE_INTEGER],
  ])('accepts %j as %d', (text, expected) => {
    const result = parseFederalOptions({ maxVanished: text }, NOW);
    expect(result.ok).toBe(true);
    expect(result.ok ? result.value.maxVanishedVotes : undefined).toBe(expected);
  });

  it.each([
    '-1',
    '+3',
    '1.5',
    '1e3',
    '0x10',
    '6x',
    'six',
    '',
    '   ',
    '9007199254740992',
    '99999999999999999999',
    'Infinity',
    'NaN',
  ])('rejects %j with a problem naming --max-vanished', (text) => {
    expect(issueOptions({ maxVanished: text })).toEqual(['--max-vanished']);
  });

  it('is omitted from the options when absent, so existing literals keep compiling and meaning', () => {
    const result = parseFederalOptions({}, NOW);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect('maxVanishedVotes' in result.value).toBe(false);
      expect('allowStaleMenu' in result.value).toBe(false);
    }
  });
});

describe('--allow-stale-menu', () => {
  it('is carried through when set and omitted when not', () => {
    const set = parseFederalOptions({ allowStaleMenu: true }, NOW);
    expect(set.ok ? set.value.allowStaleMenu : undefined).toBe(true);
    const unset = parseFederalOptions({ allowStaleMenu: false }, NOW);
    expect(unset.ok && 'allowStaleMenu' in unset.value).toBe(false);
  });
});

describe('the Senate flags need the votes step', () => {
  it.each(['members', 'bills'])('rejects --max-vanished with --only %s', (only) => {
    expect(issueOptions({ only, maxVanished: '3' })).toEqual(['--max-vanished']);
  });

  it.each(['members', 'bills'])('rejects --allow-stale-menu with --only %s', (only) => {
    expect(issueOptions({ only, allowStaleMenu: true })).toEqual(['--allow-stale-menu']);
  });

  it.each([undefined, 'votes'])('accepts both flags with --only %s', (only) => {
    const result = parseFederalOptions({ only, maxVanished: '6', allowStaleMenu: true }, NOW);
    expect(result.ok).toBe(true);
    expect(result.ok ? result.value.maxVanishedVotes : undefined).toBe(6);
    expect(result.ok ? result.value.allowStaleMenu : undefined).toBe(true);
  });

  it('reports every problem at once, in a stable order, with nothing silently dropped', () => {
    // --max-vanished is wrong twice over (not a non-negative integer; needs the votes step).
    expect(
      issueOptions({
        congress: 'abc',
        since: 'yesterday',
        only: 'bills',
        hydrate: '0',
        maxVanished: '-1',
        allowStaleMenu: true,
      }),
    ).toEqual([
      '--congress',
      '--since',
      '--hydrate',
      '--max-vanished',
      '--max-vanished',
      '--allow-stale-menu',
    ]);
  });

  it('combines with the existing flags without disturbing them', () => {
    const result = parseFederalOptions(
      {
        congress: '119',
        since: '2026-09-01',
        only: 'votes',
        dryRun: true,
        maxVanished: '6',
        allowStaleMenu: true,
      },
      NOW,
    );
    expect(result).toMatchObject({
      ok: true,
      value: {
        congress: 119,
        explicitSince: new Date('2026-09-01T00:00:00Z'),
        only: 'votes',
        hydrationBudget: 0,
        dryRun: true,
        maxVanishedVotes: 6,
        allowStaleMenu: true,
      },
    });
  });
});

describe('the command line', () => {
  let errors: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    errors.mockRestore();
  });

  it('lists both flags in `ingest federal --help`', () => {
    const program = new Command('ingest');
    registerFederalCommand(program);
    const federal = program.commands.find((command) => command.name() === 'federal');
    const help = federal?.helpInformation() ?? '';
    expect(help).toContain('--max-vanished <n>');
    expect(help).toContain('--allow-stale-menu');
    // M1-13: the forced Senate full pass and the Congress.gov pacing.
    expect(help).toContain('--refresh');
    expect(help).toContain('--rate <n>');
  });

  it('exits 2 on an invalid flag before reading the environment or touching a source', async () => {
    const loadEnv = vi.fn(() => {
      throw new Error('the environment must not be read');
    });
    const exit = await runFederalCommand(
      { maxVanished: 'six', only: 'bills', allowStaleMenu: true },
      { loadEnv, clock: { now: () => NOW.getTime(), sleep: () => Promise.resolve() } },
    );
    expect(exit).toBe(2);
    expect(loadEnv).not.toHaveBeenCalled();
    const printed = String(errors.mock.calls[0]?.[0]);
    expect(printed).toContain('--max-vanished');
    expect(printed).toContain('--allow-stale-menu');
  });
});
