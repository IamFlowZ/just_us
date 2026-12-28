import { inspect } from 'node:util';
import { describe, expect, it } from 'vitest';
import { parseEmailAddress } from './email-address.js';

describe('parseEmailAddress', () => {
  it('trims and keeps the case as typed', () => {
    const parsed = parseEmailAddress('  Resident@Example.invalid \n');
    expect(parsed.ok && parsed.value.reveal()).toBe('Resident@Example.invalid');
  });

  it('returns a Secret: printing it shows no address', () => {
    const parsed = parseEmailAddress('resident@example.invalid');
    expect(`${JSON.stringify(parsed)}${inspect(parsed)}`).not.toContain('resident@');
  });

  it.each([
    ['', 'empty'],
    ['   ', 'empty'],
    [`${'a'.repeat(65)}@example.invalid`, 'too-long'],
    [`a@${'b'.repeat(250)}.invalid`, 'too-long'],
    ['resident', 'invalid'],
    ['resident@', 'invalid'],
    ['@example.invalid', 'invalid'],
    ['a b@example.invalid', 'invalid'],
    // Postmark reads a comma as a second recipient, and a name or a newline as more header.
    ['resident@example.invalid,other@example.invalid', 'invalid'],
    ['Resident <resident@example.invalid>', 'invalid'],
    ['resident@example.invalid\r\nBcc: other@example.invalid', 'invalid'],
  ])('refuses %j as %s', (raw, problem) => {
    expect(parseEmailAddress(raw)).toEqual({ ok: false, error: problem });
  });

  it('accepts 64 characters before the @', () => {
    expect(parseEmailAddress(`${'a'.repeat(64)}@example.invalid`).ok).toBe(true);
  });
});
