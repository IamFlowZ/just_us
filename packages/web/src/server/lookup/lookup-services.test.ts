import { createLogger, perMinute } from '@just-us/shared';
import { describe, expect, it } from 'vitest';
import { createClientRateLimiter } from './client-rate-limiter.js';
import { SHARED_BUCKET_WARNING_MESSAGE } from './lookup-log.js';
import {
  createLookupServices,
  LOOKUP_LOG_COMPONENT,
  warnOnSharedBucket,
} from './lookup-services.js';
import { LOOKUP_SETTINGS } from './lookup-settings.js';

const T0 = Date.parse('2026-12-19T12:00:00.000Z');

function capturingLogger() {
  const lines: string[] = [];
  const logger = createLogger({
    level: 'trace',
    destination: { write: (line: string): void => void lines.push(line) },
  });
  return { logger, lines };
}

describe('warnOnSharedBucket (design §6.1)', () => {
  it('in production, warns once on the first loopback client, with no address in the line', () => {
    const { logger, lines } = capturingLogger();
    const limiter = warnOnSharedBucket(
      createClientRateLimiter({ policy: perMinute(1, 10), maxTrackedClients: 10 }),
      logger,
      true,
    );
    limiter.take('203.0.113.9', T0);
    expect(lines).toEqual([]);
    limiter.take('127.0.0.1', T0);
    limiter.take('::1', T0);
    limiter.take('127.0.0.1', T0);
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0] ?? '{}')).toMatchObject({
      level: 40,
      msg: SHARED_BUCKET_WARNING_MESSAGE,
    });
    expect(lines[0]).not.toContain('127.0.0.1');
  });

  it('outside production, never warns and returns the limiter itself', () => {
    const { logger, lines } = capturingLogger();
    const limiter = createClientRateLimiter({ policy: perMinute(1, 10), maxTrackedClients: 10 });
    expect(warnOnSharedBucket(limiter, logger, false)).toBe(limiter);
    limiter.take('127.0.0.1', T0);
    expect(lines).toEqual([]);
  });
});

describe('createLookupServices', () => {
  it('wires the reviewed settings from the environment and creates nothing at import time', () => {
    const services = createLookupServices({
      WEB_DATABASE_URL: 'postgres://justus_web:unit-test-password@localhost:5433/justus',
      LOG_LEVEL: 'silent',
    });
    expect(services.deadlineMs).toBe(LOOKUP_SETTINGS.deadlineMs);
    expect(services.concurrencyGate.inFlight()).toBe(0);
    expect(services.rateLimiter.size()).toBe(0);
    expect(services.logger.bindings()).toMatchObject({ component: LOOKUP_LOG_COMPONENT });
    expect(JSON.stringify(Object.keys(services))).not.toContain('password');
  });

  it('throws ENV_INVALID without WEB_DATABASE_URL', () => {
    expect(() => createLookupServices({})).toThrow(/WEB_DATABASE_URL/);
  });
});
