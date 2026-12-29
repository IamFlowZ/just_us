/** The random tokens in our links: 32 bytes each, held in a Secret so no log or error can print one. */
import { createHash, randomBytes } from 'node:crypto';
import { createSecret, type Secret } from '@just-us/shared';
import type { UnsubscribeToken } from '../sender/sender.js';

/** A token as it stands in a link. Only the SHA-256 of a confirm token is stored. */
export type LinkToken = Secret<'link token'>;

const LINK_TOKEN_BYTES = 32;
/** 32 bytes in base64url without padding. */
const LINK_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

function randomTokenText(): string {
  return randomBytes(LINK_TOKEN_BYTES).toString('base64url');
}

export function createLinkToken(): LinkToken {
  return createSecret('link token', randomTokenText());
}

/** Stored as it is, because every digest prints it in a link. */
export function createUnsubscribeToken(): UnsubscribeToken {
  return createSecret('unsubscribe token', randomTokenText());
}

/** Pure. A path segment as a token, or null when it cannot be one of ours. */
export function parseLinkToken(raw: string | undefined): LinkToken | null {
  return raw !== undefined && LINK_TOKEN_PATTERN.test(raw) ? createSecret('link token', raw) : null;
}

/** Pure. What `magic_link_tokens.token_hash` holds. The token is random, so it needs no salt. */
export function hashLinkToken(token: LinkToken): string {
  return createHash('sha256').update(token.reveal()).digest('hex');
}
