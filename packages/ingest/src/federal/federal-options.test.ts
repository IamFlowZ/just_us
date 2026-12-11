import { describe, expect, it } from 'vitest';
import {
  billsScope,
  DEFAULT_HYDRATION_BUDGET,
  FEDERAL_STEP_ORDER,
  type FederalIngestOptions,
  houseVotesScope,
  membersScope,
  parseFederalOptions,
  parseSinceArgument,
} from './federal-options.js';

const NOW = new Date('2026-09-26T12:00:00Z');

function parseOk(raw: unknown): FederalIngestOptions {
  const result = parseFederalOptions(raw, NOW);
  if (!result.ok) {
    throw result.error;
  }
  return result.value;
}

function problems(raw: unknown): readonly string[] {
  const result = parseFederalOptions(raw, NOW);
  if (result.ok) {
    throw new Error('expected invalid options');
  }
  return result.error.issues.map((issue) => `${issue.option}: ${issue.problem}`);
}

describe('scopes and order', () => {
  it('names the ingest_runs scopes', () => {
    expect(membersScope(119)).toBe('federal:members:119');
    expect(billsScope(119)).toBe('federal:bills:119');
    expect(houseVotesScope(119, 2)).toBe('federal:votes:119-2');
    expect(FEDERAL_STEP_ORDER).toEqual(['members', 'votes', 'bills']);
  });
});

describe('parseFederalOptions', () => {
  it('defaults to the current congress, every step, no hydration, no dry run', () => {
    expect(parseOk({})).toEqual({
      congress: 119,
      explicitSince: undefined,
      only: undefined,
      hydrationBudget: 0,
      dryRun: false,
    });
  });

  it('accepts every flag', () => {
    expect(
      parseOk({ congress: '119', since: '2026-09-01', only: 'bills', hydrate: '12', dryRun: true }),
    ).toEqual({
      congress: 119,
      explicitSince: new Date('2026-09-01T00:00:00Z'),
      only: 'bills',
      hydrationBudget: 12,
      dryRun: true,
    });
  });

  it('reads a bare --hydrate as the default budget and "all" as infinity', () => {
    expect(parseOk({ hydrate: true }).hydrationBudget).toBe(DEFAULT_HYDRATION_BUDGET);
    expect(DEFAULT_HYDRATION_BUDGET).toBe(250);
    expect(parseOk({ hydrate: 'all' }).hydrationBudget).toBe(Number.POSITIVE_INFINITY);
  });

  it('accepts an older congress for votes and bills', () => {
    expect(parseOk({ congress: '117', only: 'votes' }).congress).toBe(117);
  });

  it('reports every problem at once', () => {
    expect(problems({ congress: '116', since: 'yesterday', only: 'senate', hydrate: '0' })).toEqual(
      [
        '--congress: must be between 117 and 119 (the current congress), got 116',
        '--since: must be YYYY-MM-DD or an ISO date-time with Z or an offset, got "yesterday"',
        '--only: must be one of members, bills, votes, got "senate"',
        '--hydrate: must be a positive integer or "all", got "0"',
      ],
    );
  });

  it('rejects a future congress, a future --since, and --hydrate without bills', () => {
    expect(problems({ congress: '120' })).toHaveLength(1);
    expect(problems({ since: '2026-09-27' })).toEqual([
      '--since: must not be in the future (2026-09-27T00:00:00.000Z)',
    ]);
    expect(problems({ only: 'votes', hydrate: true })).toEqual([
      '--hydrate: needs the bills step, but --only is votes',
    ]);
  });

  it('allows members only for the current congress', () => {
    expect(problems({ congress: '118', only: 'members' })[0]).toContain(
      'members can only be listed for the current congress (119)',
    );
  });

  it('rejects non-integer congresses and malformed bags', () => {
    expect(problems({ congress: '119.5' })[0]).toContain('must be an integer');
    expect(problems({ dryRun: 'yes' })).toHaveLength(1);
  });
});

describe('parseFederalOptions: the Senate menu-guard overrides (M1-08 P5)', () => {
  it('reads --max-vanished and --allow-stale-menu', () => {
    expect(parseOk({ maxVanished: '6', allowStaleMenu: true })).toEqual({
      congress: 119,
      explicitSince: undefined,
      only: undefined,
      hydrationBudget: 0,
      dryRun: false,
      maxVanishedVotes: 6,
      allowStaleMenu: true,
    });
    expect(parseOk({ only: 'votes', maxVanished: '0' }).maxVanishedVotes).toBe(0);
    expect(parseOk({ only: 'votes', allowStaleMenu: true }).allowStaleMenu).toBe(true);
  });

  it('leaves both out when absent, so existing option literals still compare equal', () => {
    const parsed = parseOk({ only: 'votes' });
    expect(parsed).not.toHaveProperty('maxVanishedVotes');
    expect(parsed).not.toHaveProperty('allowStaleMenu');
    expect(parseOk({ allowStaleMenu: false })).not.toHaveProperty('allowStaleMenu');
  });

  it.each(['-1', '2.5', 'six', '', '99999999999999999999'])(
    'rejects --max-vanished %j',
    (value) => {
      expect(problems({ maxVanished: value })).toEqual([
        `--max-vanished: must be a non-negative integer, got "${value}"`,
      ]);
    },
  );

  it('needs the votes step, as --hydrate needs the bills step', () => {
    expect(problems({ only: 'bills', maxVanished: '6', allowStaleMenu: true })).toEqual([
      '--max-vanished: needs the votes step, but --only is bills',
      '--allow-stale-menu: needs the votes step, but --only is bills',
    ]);
    expect(problems({ only: 'members', allowStaleMenu: true })).toEqual([
      '--allow-stale-menu: needs the votes step, but --only is members',
    ]);
  });

  it('rejects a non-boolean --allow-stale-menu bag value', () => {
    expect(problems({ allowStaleMenu: 'yes' })).toHaveLength(1);
  });
});

describe('parseFederalOptions: --refresh and --rate (M1-13 U2, U3)', () => {
  it('reads --refresh as refreshSenateSessions, with --only votes or every step', () => {
    expect(parseOk({ refresh: true }).refreshSenateSessions).toBe(true);
    expect(parseOk({ only: 'votes', refresh: true }).refreshSenateSessions).toBe(true);
  });

  it('combines --refresh with --since, --dry-run and the menu-guard overrides', () => {
    expect(
      parseOk({
        refresh: true,
        since: '2026-09-01',
        dryRun: true,
        maxVanished: '7',
        allowStaleMenu: true,
      }),
    ).toEqual({
      congress: 119,
      explicitSince: new Date('2026-09-01T00:00:00Z'),
      only: undefined,
      hydrationBudget: 0,
      dryRun: true,
      maxVanishedVotes: 7,
      allowStaleMenu: true,
      refreshSenateSessions: true,
    });
  });

  it('--refresh needs the votes step', () => {
    expect(problems({ only: 'bills', refresh: true })).toEqual([
      '--refresh: needs the votes step, but --only is bills',
    ]);
    expect(problems({ only: 'members', refresh: true })).toEqual([
      '--refresh: needs the votes step, but --only is members',
    ]);
  });

  it('reads --rate as a positive integer of requests per hour, with any step', () => {
    expect(parseOk({ rate: '15000' }).congressGovRequestsPerHour).toBe(15_000);
    expect(parseOk({ rate: ' 1 ' }).congressGovRequestsPerHour).toBe(1);
    for (const only of ['members', 'bills', 'votes']) {
      expect(parseOk({ only, rate: '3600' }).congressGovRequestsPerHour).toBe(3_600);
    }
  });

  it.each(['0', '-1', '1.5', '1e4', 'abc', '', '9007199254740992'])(
    'rejects --rate %j',
    (value) => {
      expect(problems({ rate: value })).toEqual([
        `--rate: must be a positive integer (requests per hour), got "${value}"`,
      ]);
    },
  );

  it('omits both keys when the flags are absent (or --refresh is false)', () => {
    const parsed = parseOk({ refresh: false });
    expect(parsed).not.toHaveProperty('refreshSenateSessions');
    expect(parsed).not.toHaveProperty('congressGovRequestsPerHour');
  });

  it('reports a bad --rate together with every other problem', () => {
    expect(problems({ rate: '0', only: 'bills', refresh: true, maxVanished: 'x' })).toEqual([
      '--max-vanished: must be a non-negative integer, got "x"',
      '--rate: must be a positive integer (requests per hour), got "0"',
      '--max-vanished: needs the votes step, but --only is bills',
      '--refresh: needs the votes step, but --only is bills',
    ]);
  });

  it('rejects a non-boolean --refresh bag value', () => {
    expect(problems({ refresh: 'yes' })).toHaveLength(1);
  });
});

describe('parseSinceArgument', () => {
  it.each([
    ['2026-09-01', '2026-09-01T00:00:00.000Z'],
    ['2026-09-01T12:30:00Z', '2026-09-01T12:30:00.000Z'],
    ['2026-09-01T08:30-04:00', '2026-09-01T12:30:00.000Z'],
  ])('%s', (value, expected) => {
    expect(parseSinceArgument(value)?.toISOString()).toBe(expected);
  });

  it.each(['2026-02-30', '2026-09-01T12:30:00', '09/01/2026', ''])('%s is rejected', (value) => {
    expect(parseSinceArgument(value)).toBeUndefined();
  });
});
