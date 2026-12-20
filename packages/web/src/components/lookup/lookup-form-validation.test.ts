import { INVALID_ADDRESS_REASONS, parseAddressInput } from '@just-us/geo';
import { describe, expect, it } from 'vitest';
import {
  ADDRESS_FIELD_PROBLEMS,
  ADDRESS_MAX_CHARACTERS,
  validateAddressField,
} from './lookup-form-validation.js';

const CASES = [
  '',
  ' ',
  '\t\n  \r',
  'a',
  '  a  ',
  'a'.repeat(100),
  'a'.repeat(101),
  ` ${'a'.repeat(100)} `,
  `${'a'.repeat(50)}      ${'a'.repeat(49)}`,
  `${'a'.repeat(50)}      ${'a'.repeat(50)}`,
  `${'a'.repeat(50)}\n\n${'a'.repeat(49)}`,
  '20 E Main St, Nashville, IN 47448',
] as const;

describe('validateAddressField mirrors parseAddressInput', () => {
  it.each(CASES.map((value) => [JSON.stringify(value).slice(0, 40), value] as const))(
    '%s',
    (_label, value) => {
      const server = parseAddressInput(value);
      expect(validateAddressField(value)).toBe(server.ok ? null : server.error.reason);
    },
  );

  it('uses the same limit and the same problem words', () => {
    const tooLong = parseAddressInput('a'.repeat(ADDRESS_MAX_CHARACTERS + 1));
    expect(tooLong.ok ? null : tooLong.error.maxLength).toBe(ADDRESS_MAX_CHARACTERS);
    expect([...ADDRESS_FIELD_PROBLEMS]).toEqual([...INVALID_ADDRESS_REASONS]);
  });
});
