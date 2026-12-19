/**
 * The lookup's reviewed limits (design §7.2, approved 2026-12-19). Code, not configuration, for the
 * same reason as the geocoder constants: changing them changes how hard we lean on the Census.
 */
import { perMinute } from '@just-us/shared';
import { LOOKUP_REQUEST_BODY_LIMIT_BYTES } from './lookup-request-body-limit.js';

export const LOOKUP_SETTINGS = {
  /** Ten lookups at once, then one more per minute, per IPv4 address or IPv6 /64. */
  perClientRateLimit: perMinute(1, 10),
  /** The limiter's memory bound; the oldest network is forgotten first. */
  maxTrackedClients: 10_000,
  /** At most three Census requests each, so at most 24 queued behind the 2 req/s host bucket. */
  maxConcurrentLookups: 8,
  /** Without it the worst case is about 63 s (two 10 s attempts for up to three requests). */
  deadlineMs: 15_000,
  busyRetryAfterSeconds: 30,
  censusUnavailableRetryAfterSeconds: 120,
  /** Also passed to node({ bodySizeLimit }) in astro.config.ts. */
  requestBodyLimitBytes: LOOKUP_REQUEST_BODY_LIMIT_BYTES,
} as const;
