import { inspect } from 'node:util';
import { describe, expect, it } from 'vitest';
import { createSecret, isSecret } from './secret.js';

/**
 * Design contract (docs/design/M1-03-http-client.md §3.1, and the M1-07 addendum: "Secret
 * documentation covers resident-supplied input, not only credentials"): the wrapped value must be
 * unreachable through JSON.stringify, template-literal interpolation, String(), and util.inspect
 * (which is what pino, console.log and error contexts all use under the hood).
 */
describe('Secret — never leaks its value', () => {
  const RAW_VALUE = 'postgres://justus:s3cr3t-password@localhost:5433/justus';

  it('reveal() returns the exact original value', () => {
    const secret = createSecret('DATABASE_URL', RAW_VALUE);
    expect(secret.reveal()).toBe(RAW_VALUE);
  });

  it('JSON.stringify never contains the value, alone or nested in an object', () => {
    const secret = createSecret('DATABASE_URL', RAW_VALUE);
    expect(JSON.stringify(secret)).toBe('"[redacted DATABASE_URL]"');
    expect(JSON.stringify({ config: { url: secret } })).toBe(
      '{"config":{"url":"[redacted DATABASE_URL]"}}',
    );
    expect(JSON.stringify(secret)).not.toContain('s3cr3t');
  });

  it('template-literal interpolation and String() print the placeholder', () => {
    const secret = createSecret('CONGRESS_API_KEY', RAW_VALUE);
    expect(`key=${secret}`).toBe('key=[redacted CONGRESS_API_KEY]');
    expect(String(secret)).toBe('[redacted CONGRESS_API_KEY]');
    expect(`${secret}`).not.toContain('s3cr3t');
  });

  it('util.inspect (what console.log and pino use for objects) prints the placeholder', () => {
    const secret = createSecret('OPENSTATES_API_KEY', RAW_VALUE);
    expect(inspect(secret)).toBe('[redacted OPENSTATES_API_KEY]');
    expect(inspect({ nested: { key: secret } })).toContain('[redacted OPENSTATES_API_KEY]');
    expect(inspect({ nested: { key: secret } })).not.toContain('s3cr3t');
  });

  it('no enumerable data property carries the raw value', () => {
    const secret = createSecret('DATABASE_URL', RAW_VALUE);
    for (const value of Object.values(secret)) {
      if (typeof value === 'string') {
        expect(value).not.toBe(RAW_VALUE);
      }
    }
    expect(Object.keys(secret)).not.toContain(RAW_VALUE);
  });

  it('is frozen', () => {
    const secret = createSecret('DATABASE_URL', RAW_VALUE);
    expect(Object.isFrozen(secret)).toBe(true);
  });

  it('carries its label for placeholder/debugging purposes only', () => {
    const secret = createSecret('ANTHROPIC_API_KEY', RAW_VALUE);
    expect(secret.label).toBe('ANTHROPIC_API_KEY');
  });

  it('wraps resident-supplied input (e.g. a typed address), not only credentials', () => {
    // M1-07 addendum: Secret documentation must cover resident-supplied input such as the address
    // typed into `just lookup`, not only API keys and connection strings.
    const address = '200 W Washington St, Indianapolis, IN 46204';
    const secret = createSecret('resident-address', address);
    expect(secret.reveal()).toBe(address);
    expect(JSON.stringify(secret)).not.toContain('Washington');
    expect(String(secret)).not.toContain('Washington');
    expect(inspect(secret)).not.toContain('Washington');
  });
});

describe('isSecret', () => {
  it('is true only for objects created by createSecret', () => {
    expect(isSecret(createSecret('LOG_LEVEL', 'info'))).toBe(true);
  });

  it.each([
    ['a plain string', 'not a secret'],
    ['a plain object', { reveal: () => 'x' }],
    ['null', null],
    ['undefined', undefined],
    ['a number', 42],
    ['an array', ['redacted']],
  ])('is false for %s', (_label, value) => {
    expect(isSecret(value)).toBe(false);
  });

  it('cannot be forged by shape alone (the brand is a module-private symbol)', () => {
    const impostor = {
      label: 'DATABASE_URL',
      reveal: () => 'not-actually-secret',
      toJSON: () => '[redacted DATABASE_URL]',
      toString: () => '[redacted DATABASE_URL]',
    };
    expect(isSecret(impostor)).toBe(false);
  });
});
