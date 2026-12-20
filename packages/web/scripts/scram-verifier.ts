/**
 * Client-side SCRAM-SHA-256 verifier for the web login role (M2-10; M2-04 review note). Postgres
 * stores an already-encrypted password string as-is, so CREATE/ALTER ROLE never carries the
 * plaintext and a failed statement can only write the verifier to the server log.
 */
import { createHash, createHmac, pbkdf2Sync } from 'node:crypto';

/** Printable ASCII, so SASLprep is the identity and the verifier matches what Postgres computes. */
export const WEB_ROLE_PASSWORD_PATTERN: RegExp = /^[\x21-\x7e]{12,128}$/;
/** Postgres' default `scram_iterations`. */
export const SCRAM_ITERATIONS = 4_096;
/** Postgres generates 16-byte salts; the verifier accepts exactly that length. */
export const SCRAM_SALT_BYTES = 16;
const SHA256_BYTES = 32;

function hmacSha256(key: Uint8Array, message: string): Buffer {
  return createHmac('sha256', key).update(message, 'utf8').digest();
}

/**
 * Pure. 'SCRAM-SHA-256$4096:<salt b64>$<StoredKey b64>:<ServerKey b64>' (RFC 5802/7677, as Postgres
 * stores it): SaltedPassword = PBKDF2-HMAC-SHA-256(password, salt, 4096, 32); ClientKey =
 * HMAC(SaltedPassword, 'Client Key'); StoredKey = SHA-256(ClientKey); ServerKey =
 * HMAC(SaltedPassword, 'Server Key'). Throws RangeError (a programmer error) when the salt is not
 * 16 bytes or the password does not match {@link WEB_ROLE_PASSWORD_PATTERN}; the message never
 * includes the password.
 */
export function computeScramSha256Verifier(password: string, salt: Uint8Array): string {
  if (salt.length !== SCRAM_SALT_BYTES) {
    throw new RangeError(`SCRAM salt must be ${SCRAM_SALT_BYTES} bytes, got ${salt.length}`);
  }
  if (!WEB_ROLE_PASSWORD_PATTERN.test(password)) {
    throw new RangeError('SCRAM password must be 12–128 printable ASCII characters');
  }
  const saltedPassword = pbkdf2Sync(password, salt, SCRAM_ITERATIONS, SHA256_BYTES, 'sha256');
  const clientKey = hmacSha256(saltedPassword, 'Client Key');
  const storedKey = createHash('sha256').update(clientKey).digest();
  const serverKey = hmacSha256(saltedPassword, 'Server Key');
  const encodedSalt = Buffer.from(salt).toString('base64');
  return `SCRAM-SHA-256$${SCRAM_ITERATIONS}:${encodedSalt}$${storedKey.toString('base64')}:${serverKey.toString('base64')}`;
}
