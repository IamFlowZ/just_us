import { describe, expect, it } from 'vitest';
import { MAX_RECENT_ACTIVITY_LIMIT } from '../lookup/recent-activity.js';
import {
  DEFAULT_RECENT_ACTIVITY_LIMIT,
  LOOKUP_USAGE,
  type LookupArguments,
  type LookupArgumentsProblem,
  parseLookupArguments,
} from './lookup-arguments.js';
import { renderArgumentsProblemText } from './render-lookup-report.js';

const STATEHOUSE_WORDS = ['200', 'W', 'Washington', 'St,', 'Indianapolis,', 'IN', '46204'];
const STATEHOUSE = '200 W Washington St, Indianapolis, IN 46204';

function parsed(argv: ReadonlyArray<string>): LookupArguments {
  const result = parseLookupArguments(argv);
  if (!result.ok) {
    throw new Error(`expected arguments, got ${JSON.stringify(result.error)}`);
  }
  return result.value;
}

function problemOf(argv: ReadonlyArray<string>): LookupArgumentsProblem {
  const result = parseLookupArguments(argv);
  if (result.ok) {
    throw new Error('expected a problem');
  }
  return result.error;
}

describe('parseLookupArguments', () => {
  it('joins the words just re-split, so split and quoted input are the same address', () => {
    expect(parsed(STATEHOUSE_WORDS).address.reveal()).toBe(STATEHOUSE);
    expect(parsed([STATEHOUSE]).address.reveal()).toBe(STATEHOUSE);
    expect(parsed([`  ${STATEHOUSE}  `]).address.reveal()).toBe(STATEHOUSE);
  });

  it('defaults to text output and five recent items', () => {
    const args = parsed(STATEHOUSE_WORDS);
    expect(args.json).toBe(false);
    expect(args.limit).toBe(DEFAULT_RECENT_ACTIVITY_LIMIT);
    expect(DEFAULT_RECENT_ACTIVITY_LIMIT).toBe(5);
  });

  it('accepts flags before and after the address', () => {
    for (const argv of [
      ['--json', '--limit', '3', ...STATEHOUSE_WORDS],
      [...STATEHOUSE_WORDS, '--json', '--limit', '3'],
      ['200', 'W', '--limit', '3', 'Washington', 'St,', 'Indianapolis,', '--json', 'IN', '46204'],
      ['--limit=3', '--json', STATEHOUSE],
    ]) {
      const args = parsed(argv);
      expect(args.json).toBe(true);
      expect(args.limit).toBe(3);
      expect(args.address.reveal()).toBe(STATEHOUSE);
    }
  });

  it.each([
    ['0', 0],
    ['50', 50],
    ['007', 7],
  ])('accepts --limit %s', (value, limit) => {
    expect(parsed(['--limit', value, STATEHOUSE]).limit).toBe(limit);
  });

  it.each(['51', '-1', 'abc', '2.5', '', ' 5', '1e1'])(
    'rejects --limit %j as invalid-limit',
    (value) => {
      expect(problemOf(['--limit', value, STATEHOUSE])).toEqual({
        kind: 'usage',
        reason: 'invalid-limit',
      });
    },
  );

  it('rejects --limit without a value as invalid-limit', () => {
    expect(problemOf([STATEHOUSE, '--limit'])).toEqual({ kind: 'usage', reason: 'invalid-limit' });
  });

  it('reports a missing address', () => {
    expect(problemOf([])).toEqual({ kind: 'usage', reason: 'missing-address' });
    expect(problemOf(['--json'])).toEqual({ kind: 'usage', reason: 'missing-address' });
  });

  it('reports an unknown option without echoing any of argv', () => {
    const problem = problemOf(['--bogus', ...STATEHOUSE_WORDS]);
    expect(problem).toEqual({ kind: 'usage', reason: 'unknown-option' });
    const argvWithDashWord = ['1', 'Main', 'St', '-Apt', '4', 'Anytown'];
    const dashProblem = problemOf(argvWithDashWord);
    expect(dashProblem).toEqual({ kind: 'usage', reason: 'unknown-option' });
    if (dashProblem.kind === 'usage') {
      const text = renderArgumentsProblemText(dashProblem);
      expect(text).toContain(LOOKUP_USAGE);
      for (const fragment of ['-Apt', 'Anytown', 'bogus']) {
        expect(text).not.toContain(fragment);
      }
    }
  });

  it('ends option parsing at --, for an address word that starts with a dash', () => {
    expect(parsed(['--', '-Apt', '4', 'Main', 'St']).address.reveal()).toBe('-Apt 4 Main St');
    expect(parsed(['--json', '--', '-Apt', '4', 'Main', 'St']).json).toBe(true);
  });

  it.each([['--help'], ['-h'], [...STATEHOUSE_WORDS, '--help']])(
    'answers %j with help',
    (...argv) => {
      expect(problemOf(argv)).toEqual({ kind: 'help' });
    },
  );

  it('rejects an empty or over-long address with the address problem', () => {
    expect(problemOf([''])).toEqual({ kind: 'invalid-address', reason: 'empty', maxLength: 100 });
    expect(problemOf(['   ', '  '])).toMatchObject({ reason: 'empty' });
    expect(problemOf(['1', 'x'.repeat(100)])).toEqual({
      kind: 'invalid-address',
      reason: 'too-long',
      maxLength: 100,
    });
  });

  it('keeps the address opaque in the parsed arguments', () => {
    const args = parsed(STATEHOUSE_WORDS);
    expect(JSON.stringify(args)).not.toContain('Washington');
    expect(JSON.stringify(args)).toContain('[redacted address-input]');
  });

  it('parses independently each time: no state leaks between calls', () => {
    expect(parsed(['--json', '--limit', '9', STATEHOUSE]).limit).toBe(9);
    const again = parsed([STATEHOUSE]);
    expect(again.json).toBe(false);
    expect(again.limit).toBe(DEFAULT_RECENT_ACTIVITY_LIMIT);
  });
});

describe('LOOKUP_USAGE', () => {
  it('names the --limit range from MAX_RECENT_ACTIVITY_LIMIT', () => {
    expect(LOOKUP_USAGE).toContain(`[--limit <0-${MAX_RECENT_ACTIVITY_LIMIT}>]`);
  });
});
