/** HTTP Basic auth for the webhook, in constant time. */
import { createHash, timingSafeEqual } from 'node:crypto';
import type { MailEnvironment } from '../mail-environment.js';

export type WebhookCredentials = Pick<
  MailEnvironment,
  'POSTMARK_WEBHOOK_USERNAME' | 'POSTMARK_WEBHOOK_PASSWORD'
>;

const BASIC_CREDENTIALS_PATTERN = /^Basic +([A-Za-z0-9+/]+={0,2})$/i;

/** Equal digests are equal strings; digests have one length, so the comparison leaks none. */
function isEqualInConstantTime(left: string, right: string): boolean {
  const digest = (value: string): Buffer => createHash('sha256').update(value, 'utf8').digest();
  return timingSafeEqual(digest(left), digest(right));
}

/** The user name and password of an Authorization header; two empty strings when it has none. */
function readBasicCredentials(header: string | null): {
  readonly username: string;
  readonly password: string;
} {
  const encoded = BASIC_CREDENTIALS_PATTERN.exec(header ?? '')?.[1] ?? '';
  const decoded = Buffer.from(encoded, 'base64').toString('utf8');
  const separator = decoded.indexOf(':');
  return separator === -1
    ? { username: '', password: '' }
    : { username: decoded.slice(0, separator), password: decoded.slice(separator + 1) };
}

/** Both comparisons always run, so a wrong user name takes as long as a wrong password. */
export function hasWebhookCredentials(
  authorization: string | null,
  expected: WebhookCredentials,
): boolean {
  const { username, password } = readBasicCredentials(authorization);
  const isUsernameEqual = isEqualInConstantTime(
    username,
    expected.POSTMARK_WEBHOOK_USERNAME.reveal(),
  );
  const isPasswordEqual = isEqualInConstantTime(
    password,
    expected.POSTMARK_WEBHOOK_PASSWORD.reveal(),
  );
  return isUsernameEqual && isPasswordEqual;
}
