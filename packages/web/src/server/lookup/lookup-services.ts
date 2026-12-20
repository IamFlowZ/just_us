/**
 * Everything the lookup route touches, created once per server process on the first on-demand
 * request (never at build time). The limiter map and the gate counter are the route's only mutable
 * state, and they live here, at the edge.
 */
import type { DatabaseExecutor } from '@just-us/db';
import {
  blankToUndefined,
  type Clock,
  createHttpClient,
  createLogger,
  type HttpClient,
  type Logger,
  loadEnvironment,
  systemClock,
} from '@just-us/shared';
import { z } from 'zod';
import { getServerDatabase } from '../server-database.js';
import { loadWebEnvironment } from '../web-environment.js';
import { isLoopbackClientAddress } from './client-network.js';
import { type ClientRateLimiter, createClientRateLimiter } from './client-rate-limiter.js';
import { type ConcurrencyGate, createConcurrencyGate } from './concurrency-gate.js';
import { writeDatabasePoolError, writeSharedBucketWarning } from './lookup-log.js';
import { LOOKUP_SETTINGS } from './lookup-settings.js';

export interface LookupServices {
  /** One per process (M1-03 rule 1): its host bucket keeps every Census request at 2 req/s or less. */
  readonly http: HttpClient;
  readonly database: () => Promise<DatabaseExecutor>;
  readonly clock: Pick<Clock, 'now'>;
  /** component: 'web-lookup' */
  readonly logger: Logger;
  readonly rateLimiter: ClientRateLimiter;
  readonly concurrencyGate: ConcurrencyGate;
  readonly deadlineMs: number;
}

/** The `component` binding of every lookup log line. */
export const LOOKUP_LOG_COMPONENT = 'web-lookup' as const;

const PRODUCTION_NODE_ENV = 'production';

/** NODE_ENV, read only for the shared-bucket warning (design §7.1). */
const lookupEnvironmentSchema = z.object({
  NODE_ENV: z.preprocess(blankToUndefined, z.string().optional()),
});

/**
 * In production, warns once on the first loopback client address: behind a proxy without
 * security.allowedDomains every visitor looks like 127.0.0.1 and shares one bucket (design §6.1).
 */
export function warnOnSharedBucket(
  limiter: ClientRateLimiter,
  logger: Logger,
  isProduction: boolean,
): ClientRateLimiter {
  if (!isProduction) {
    return limiter;
  }
  let warned = false;
  return Object.freeze({
    take: (clientAddress: string, now: number) => {
      if (!warned && isLoopbackClientAddress(clientAddress)) {
        warned = true;
        writeSharedBucketWarning(logger);
      }
      return limiter.take(clientAddress, now);
    },
    size: limiter.size,
  });
}

/** What a caller may replace (the test-only fixture services); everything else is production's. */
export interface LookupServicesOverrides {
  readonly http?: HttpClient;
  readonly logger?: Logger;
  readonly deadlineMs?: number;
}

/** Builds the services from the environment. Throws EnvValidationError on a bad environment. */
export function createLookupServices(
  source: Readonly<Record<string, string | undefined>> = process.env,
  overrides: LookupServicesOverrides = {},
): LookupServices {
  const webEnvironment = loadWebEnvironment(source);
  const lookupEnvironment = loadEnvironment(lookupEnvironmentSchema, source);
  const logger =
    overrides.logger ??
    createLogger({
      level: webEnvironment.LOG_LEVEL,
      bindings: { component: LOOKUP_LOG_COMPONENT },
    });
  const rateLimiter = createClientRateLimiter({
    policy: LOOKUP_SETTINGS.perClientRateLimit,
    maxTrackedClients: LOOKUP_SETTINGS.maxTrackedClients,
  });
  return Object.freeze({
    http: overrides.http ?? createHttpClient({ logger }),
    database: () => getServerDatabase((error) => writeDatabasePoolError(logger, error)),
    clock: systemClock,
    logger,
    rateLimiter: warnOnSharedBucket(
      rateLimiter,
      logger,
      lookupEnvironment.NODE_ENV === PRODUCTION_NODE_ENV,
    ),
    concurrencyGate: createConcurrencyGate(LOOKUP_SETTINGS.maxConcurrentLookups),
    deadlineMs: overrides.deadlineMs ?? LOOKUP_SETTINGS.deadlineMs,
  });
}

let services: LookupServices | undefined;

/** Memoised per server process; created on the first on-demand request (never at build). */
export function getLookupServices(): LookupServices {
  services ??= createLookupServices();
  return services;
}
