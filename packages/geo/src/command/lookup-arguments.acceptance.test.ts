/**
 * Acceptance tests for `parseLookupArguments`, derived from the card's "--limit bounds (0, 50, 51,
 * negative, non-numeric)" acceptance criterion and design §3.9/§7. Independent of the implementer's
 * own lookup-arguments.test.ts.
 */
import { describe, expect, it } from 'vitest';
import { DEFAULT_RECENT_ACTIVITY_LIMIT, parseLookupArguments } from './lookup-arguments.js';

const STATEHOUSE_WORDS = ['200', 'W', 'Washington', 'St,', 'Indianapolis,', 'IN', '46204'];

describe('parseLookupArguments (--limit bounds: 0, 50, 51, negative, non-numeric)', () => {
  it('defaults to 5 when --limit is not given', () => {
    const result = parseLookupArguments([...STATEHOUSE_WORDS]);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.limit).toBe(DEFAULT_RECENT_ACTIVITY_LIMIT);
    }
  });

  it('accepts the lower bound 0 (skips recent activity)', () => {
    const result = parseLookupArguments(['--limit', '0', ...STATEHOUSE_WORDS]);
    expect(result).toEqual({ ok: true, value: expect.objectContaining({ limit: 0 }) });
  });

  it('accepts the upper bound 50', () => {
    const result = parseLookupArguments(['--limit', '50', ...STATEHOUSE_WORDS]);
    expect(result).toEqual({ ok: true, value: expect.objectContaining({ limit: 50 }) });
  });

  it.each(['51', '-1', '100', '999'])('rejects %s (outside 0..50) as invalid-limit', (limit) => {
    const result = parseLookupArguments(['--limit', limit, ...STATEHOUSE_WORDS]);
    expect(result).toEqual({ ok: false, error: { kind: 'usage', reason: 'invalid-limit' } });
  });

  it.each(['abc', '2.5', '', '5.0', '5e1', '+5', ' 5', '5 ', 'NaN', 'Infinity', '0x5'])(
    'rejects the non-numeric value %j as invalid-limit',
    (limit) => {
      const result = parseLookupArguments(['--limit', limit, ...STATEHOUSE_WORDS]);
      expect(result).toEqual({ ok: false, error: { kind: 'usage', reason: 'invalid-limit' } });
    },
  );

  it('rejects a negative limit even when it looks like a flag (-1) rather than treating it as an option', () => {
    const result = parseLookupArguments(['--limit', '-1', ...STATEHOUSE_WORDS]);
    expect(result.ok).toBe(false);
  });

  it('--limit works whether it comes before or after the address', () => {
    const before = parseLookupArguments(['--limit', '10', ...STATEHOUSE_WORDS]);
    const after = parseLookupArguments([...STATEHOUSE_WORDS, '--limit', '10']);
    expect(before.ok).toBe(true);
    expect(after.ok).toBe(true);
    if (before.ok && after.ok) {
      expect(before.value.limit).toBe(10);
      expect(after.value.limit).toBe(10);
      expect(before.value.address.reveal()).toBe(after.value.address.reveal());
    }
  });
});

describe('parseLookupArguments (address reconstruction and usage problems)', () => {
  it('joins split argv words with single spaces, matching a single already-joined string', () => {
    const split = parseLookupArguments([...STATEHOUSE_WORDS]);
    const joined = parseLookupArguments([STATEHOUSE_WORDS.join(' ')]);
    expect(split.ok).toBe(true);
    expect(joined.ok).toBe(true);
    if (split.ok && joined.ok) {
      expect(split.value.address.reveal()).toBe(joined.value.address.reveal());
      expect(split.value.address.reveal()).toBe('200 W Washington St, Indianapolis, IN 46204');
    }
  });

  it('--json defaults to false and is recognized as a boolean flag', () => {
    const withoutFlag = parseLookupArguments([...STATEHOUSE_WORDS]);
    const withFlag = parseLookupArguments(['--json', ...STATEHOUSE_WORDS]);
    expect(withoutFlag.ok && withoutFlag.value.json).toBe(false);
    expect(withFlag.ok && withFlag.value.json).toBe(true);
  });

  it('no address at all is missing-address', () => {
    expect(parseLookupArguments([])).toEqual({
      ok: false,
      error: { kind: 'usage', reason: 'missing-address' },
    });
    expect(parseLookupArguments(['--json'])).toEqual({
      ok: false,
      error: { kind: 'usage', reason: 'missing-address' },
    });
  });

  it('an unrecognized flag is unknown-option, and the problem never carries the flag text itself', () => {
    const result = parseLookupArguments(['--bogus', ...STATEHOUSE_WORDS]);
    expect(result).toEqual({ ok: false, error: { kind: 'usage', reason: 'unknown-option' } });
    expect(JSON.stringify(result)).not.toContain('bogus');
  });

  it('-- ends option parsing, so an address word starting with a dash is taken literally', () => {
    const result = parseLookupArguments(['--', '-Apt', '4', 'Main', 'St']);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.address.reveal()).toBe('-Apt 4 Main St');
    }
  });

  it('--help is a distinct outcome, never an error, regardless of position', () => {
    expect(parseLookupArguments(['--help'])).toEqual({ ok: false, error: { kind: 'help' } });
    expect(parseLookupArguments(['-h'])).toEqual({ ok: false, error: { kind: 'help' } });
    expect(parseLookupArguments(['--help', ...STATEHOUSE_WORDS])).toEqual({
      ok: false,
      error: { kind: 'help' },
    });
  });

  it('an empty (whitespace-only) address is rejected as invalid-address, not accepted as a single space', () => {
    const result = parseLookupArguments(['   ']);
    expect(result).toEqual({
      ok: false,
      error: { kind: 'invalid-address', reason: 'empty', maxLength: 100 },
    });
  });

  it('an address over 100 characters after joining is too-long', () => {
    const longWord = 'X'.repeat(101);
    const result = parseLookupArguments([longWord]);
    expect(result).toEqual({
      ok: false,
      error: { kind: 'invalid-address', reason: 'too-long', maxLength: 100 },
    });
  });
});
