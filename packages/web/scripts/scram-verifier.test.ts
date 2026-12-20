import { createHash, createHmac, pbkdf2Sync } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  computeScramSha256Verifier,
  SCRAM_ITERATIONS,
  WEB_ROLE_PASSWORD_PATTERN,
} from './scram-verifier.js';

/** RFC 7677 §3's example credentials. */
const RFC_PASSWORD = 'pencil';
const RFC_SALT_BASE64 = 'W22ZaJ0SNY7soEsUEjb6gQ==';
/** RFC 7677's password is 6 characters; the web role rule needs 12, so the vector pads it. */
const VECTOR_PASSWORD = `${RFC_PASSWORD}-pencil-pencil`;
const salt = new Uint8Array(Buffer.from(RFC_SALT_BASE64, 'base64'));

/** An independent derivation written out step by step (RFC 5802 §3), not a call to the module. */
function expectedVerifier(password: string, saltBytes: Uint8Array): string {
  const salted = pbkdf2Sync(Buffer.from(password, 'utf8'), saltBytes, 4096, 32, 'sha256');
  const clientKey = createHmac('sha256', salted).update('Client Key').digest();
  const storedKey = createHash('sha256').update(clientKey).digest('base64');
  const serverKey = createHmac('sha256', salted).update('Server Key').digest('base64');
  return `SCRAM-SHA-256$4096:${RFC_SALT_BASE64}$${storedKey}:${serverKey}`;
}

describe('computeScramSha256Verifier', () => {
  it('matches an independent RFC 5802 derivation with RFC 7677’s salt', () => {
    expect(computeScramSha256Verifier(VECTOR_PASSWORD, salt)).toBe(
      expectedVerifier(VECTOR_PASSWORD, salt),
    );
  });

  it('has Postgres’ stored format and never contains the password', () => {
    const verifier = computeScramSha256Verifier(VECTOR_PASSWORD, salt);
    expect(verifier).toMatch(
      new RegExp(
        `^SCRAM-SHA-256\\$${SCRAM_ITERATIONS}:[A-Za-z0-9+/=]{24}\\$[A-Za-z0-9+/=]{44}:[A-Za-z0-9+/=]{44}$`,
      ),
    );
    expect(verifier).not.toContain(VECTOR_PASSWORD);
  });

  it('is deterministic for a fixed salt and differs for another salt', () => {
    const other = new Uint8Array(16).fill(7);
    expect(computeScramSha256Verifier(VECTOR_PASSWORD, salt)).toBe(
      computeScramSha256Verifier(VECTOR_PASSWORD, salt),
    );
    expect(computeScramSha256Verifier(VECTOR_PASSWORD, other)).not.toBe(
      computeScramSha256Verifier(VECTOR_PASSWORD, salt),
    );
  });

  it('refuses a salt that is not 16 bytes', () => {
    expect(() => computeScramSha256Verifier(VECTOR_PASSWORD, new Uint8Array(8))).toThrow(
      RangeError,
    );
  });

  it('refuses a password outside the printable-ASCII rule without echoing it', () => {
    expect(() => computeScramSha256Verifier('short', salt)).toThrow(
      /^SCRAM password must be 12–128 printable ASCII characters$/,
    );
  });
});

describe('WEB_ROLE_PASSWORD_PATTERN', () => {
  it.each([
    ['justus_web_local', true],
    ['integration-only-password-7f3a', true],
    ['a'.repeat(128), true],
    ['a'.repeat(129), false],
    ['elevenchars', false],
    ['has a space in it', false],
    ['ünïcode-password', false],
    ['tab\there-password', false],
  ])('%j → %s', (password, accepted) => {
    expect(WEB_ROLE_PASSWORD_PATTERN.test(password)).toBe(accepted);
  });
});
