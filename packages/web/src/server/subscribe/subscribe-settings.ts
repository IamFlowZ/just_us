/** The sign-up's reviewed limits (M4-01 §6). The caps per address and per day are in @just-us/mail. */
import { perHour } from '@just-us/shared';
import { LOOKUP_REQUEST_BODY_LIMIT_BYTES } from '../lookup/lookup-request-body-limit.js';

const REQUESTS_PER_HOUR = 10;
/** A library's one connection can still sign up a room. */
const REQUESTS_AT_ONCE = 10;

export const SUBSCRIBE_SETTINGS = {
  /** Per IPv4 address or IPv6 /64. Stricter than the lookup's: each request can mail a stranger. */
  perClientRateLimit: perHour(REQUESTS_PER_HOUR, REQUESTS_AT_ONCE),
  maxTrackedClients: 10_000,
  /** The server has one body limit for every route (astro.config.ts). */
  requestBodyLimitBytes: LOOKUP_REQUEST_BODY_LIMIT_BYTES,
} as const;
