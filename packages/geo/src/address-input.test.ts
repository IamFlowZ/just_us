import { inspect } from 'node:util';
import { createSecret } from '@just-us/shared';
import { describe, expect, it } from 'vitest';
import { type AddressInput, parseAddressInput } from './address-input.js';

function parsed(raw: string): AddressInput {
  const result = parseAddressInput(raw);
  if (!result.ok) {
    throw new Error(`expected a valid address, got ${result.error.reason}`);
  }
  return result.value;
}

describe('parseAddressInput', () => {
  it('trims and collapses internal whitespace', () => {
    expect(parsed('  200  W   Washington St ').reveal()).toBe('200 W Washington St');
    expect(parsed('200\tW\nWashington St, Indianapolis').reveal()).toBe(
      '200 W Washington St, Indianapolis',
    );
  });

  it.each(['', '   ', '\t\n'])('rejects %j as empty', (raw) => {
    expect(parseAddressInput(raw)).toEqual({
      ok: false,
      error: { kind: 'invalid-address', reason: 'empty', maxLength: 100 },
    });
  });

  it('accepts exactly 100 characters and rejects 101', () => {
    const hundred = `1 ${'A'.repeat(98)}`;
    expect(hundred).toHaveLength(100);
    expect(parsed(hundred).reveal()).toBe(hundred);
    expect(parseAddressInput(`${hundred}B`)).toEqual({
      ok: false,
      error: { kind: 'invalid-address', reason: 'too-long', maxLength: 100 },
    });
  });

  it('measures the length after normalizing, so padding does not count', () => {
    const hundred = `1 ${'A'.repeat(98)}`;
    expect(parsed(`   ${hundred}   `).reveal()).toBe(hundred);
  });

  it('never echoes the input in a problem', () => {
    const tooLong = `200 W Washington St ${'x'.repeat(100)}`;
    const result = parseAddressInput(tooLong);
    expect(result.ok).toBe(false);
    expect(JSON.stringify(result)).not.toContain('Washington');
  });

  it('prints as a placeholder everywhere except reveal()', () => {
    const address = parsed('200 W Washington St, Indianapolis, IN 46204');
    expect(address.label).toBe('address-input');
    expect(JSON.stringify({ address })).toBe('{"address":"[redacted address-input]"}');
    expect(`${address}`).toBe('[redacted address-input]');
    expect(String(address)).toBe('[redacted address-input]');
    expect(inspect({ address })).not.toContain('Washington');
    expect(inspect(address)).toBe('[redacted address-input]');
  });

  it('only hands out branded values: a hand-made Secret is not an AddressInput', () => {
    const handMade = createSecret('address-input', '200 W Washington St');
    // @ts-expect-error a plain Secret lacks the AddressInput brand, so it cannot reach the geocoder.
    const smuggled: AddressInput = handMade;
    expect(smuggled.reveal()).toBe('200 W Washington St');
  });

  it('returns frozen results', () => {
    const result = parseAddressInput('200 W Washington St');
    expect(Object.isFrozen(result)).toBe(true);
    const problem = parseAddressInput('');
    expect(problem.ok).toBe(false);
    if (!problem.ok) {
      expect(Object.isFrozen(problem.error)).toBe(true);
    }
  });
});
