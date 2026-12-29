import { inspect } from 'node:util';
import { describe, expect, it } from 'vitest';
import {
  createLinkToken,
  createUnsubscribeToken,
  hashLinkToken,
  parseLinkToken,
} from './link-token.js';

describe('link tokens', () => {
  it('are 32 random bytes in 43 URL-safe characters, for both kinds', () => {
    const texts = [createLinkToken(), createLinkToken(), createUnsubscribeToken()].map((token) =>
      token.reveal(),
    );
    expect(new Set(texts).size).toBe(texts.length);
    for (const text of texts) {
      expect(text).toMatch(/^[\w-]{43}$/);
      expect(Buffer.from(text, 'base64url')).toHaveLength(32);
      expect(parseLinkToken(text)?.reveal()).toBe(text);
    }
  });

  it('never print themselves', () => {
    const token = createLinkToken();
    expect(`${token} ${JSON.stringify({ token })} ${inspect(token)}`).not.toContain(token.reveal());
  });

  it.each([
    undefined,
    '',
    'a'.repeat(42),
    'a'.repeat(44),
    `${'a'.repeat(42)}=`,
    `${'a'.repeat(42)}/`,
    `${'a'.repeat(43)}\n`,
  ])('refuses %j', (raw) => {
    expect(parseLinkToken(raw)).toBeNull();
  });

  it('is stored as the SHA-256 of its text', () => {
    const token = parseLinkToken('a'.repeat(43));
    expect(token === null ? null : hashLinkToken(token)).toBe(
      '66d34fba71f8f450f7e45598853e53bfc23bbd129027cbb131a2f4ffd7878cd0',
    );
  });
});
