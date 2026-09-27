import { format, inspect } from 'node:util';
import { describe, expect, it } from 'vitest';
import { createSecret, isSecret } from './secret.js';

const KEY_VALUE = 'abc123-super-secret-key';

describe('createSecret', () => {
  it('reveals the value only through reveal()', () => {
    const secret = createSecret('CONGRESS_API_KEY', KEY_VALUE);
    expect(secret.reveal()).toBe(KEY_VALUE);
    expect(secret.label).toBe('CONGRESS_API_KEY');
    expect(Object.isFrozen(secret)).toBe(true);
  });

  it('prints a placeholder through JSON, template literals, String(), inspect and format', () => {
    const secret = createSecret('CONGRESS_API_KEY', KEY_VALUE);
    const env = { CONGRESS_API_KEY: secret, nested: { list: [secret] } };
    const renderings = [
      JSON.stringify(env),
      JSON.stringify(secret),
      `${secret}`,
      String(secret),
      `${secret as unknown as string}!`,
      inspect(env, { depth: 10 }),
      inspect(secret, { showHidden: true }),
      format('%s %o %O %j', secret, secret, env, env),
    ];
    for (const rendering of renderings) {
      expect(rendering).not.toContain(KEY_VALUE);
    }
    expect(`${secret}`).toBe('[redacted CONGRESS_API_KEY]');
    expect(JSON.stringify(secret)).toBe('"[redacted CONGRESS_API_KEY]"');
    expect(inspect(secret)).toBe('[redacted CONGRESS_API_KEY]');
  });

  it('wraps resident input the same way (geo wraps the typed and the matched address)', () => {
    const address = createSecret('address-input', '200 W Washington St, Indianapolis, IN 46204');
    expect(JSON.stringify({ address })).toBe('{"address":"[redacted address-input]"}');
    expect(inspect({ address })).not.toContain('Washington');
  });
});

describe('isSecret', () => {
  it('accepts only objects built by createSecret', () => {
    expect(isSecret(createSecret('X', 'y'))).toBe(true);
    expect(isSecret({ label: 'X', reveal: () => 'y' })).toBe(false);
    expect(isSecret('y')).toBe(false);
    expect(isSecret(null)).toBe(false);
  });
});
