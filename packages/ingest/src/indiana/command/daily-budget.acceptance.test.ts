/**
 * Acceptance tests for AC7 ("Client enforces 10/min and tracks daily budget") on the ingest-owned
 * half of the budget: today's usage plan (design §4.6) and the clean-stop classification that turns
 * quota exhaustion into exit 75 rather than a failure.
 */

import {
  HttpDailyBudgetExhaustedError,
  HttpRetryExhaustedError,
  KNOWN_HOSTS,
} from '@just-us/shared';
import { describe, expect, it } from 'vitest';
import { OpenStatesRateLimitPersistedError } from '../errors.js';
import {
  classifyIngestStop,
  describeIngestStop,
  planDailyBudget,
  startOfUtcDay,
} from './daily-budget.js';

describe('planDailyBudget (AC7: daily budget seeded from prior usage)', () => {
  it('remaining = limit - usedBeforeRun, floored at zero', () => {
    expect(planDailyBudget(0, new Date('2026-09-27T12:00:00Z'), 250)).toMatchObject({
      limit: 250,
      usedBeforeRun: 0,
      remaining: 250,
    });
    expect(planDailyBudget(240, new Date('2026-09-27T12:00:00Z'), 250)).toMatchObject({
      remaining: 10,
    });
    expect(planDailyBudget(9001, new Date('2026-09-27T12:00:00Z'), 250)).toMatchObject({
      remaining: 0,
    });
  });

  it('defaults to the documented Open States daily limit of 250 when no limit is given', () => {
    expect(planDailyBudget(0, new Date('2026-09-27T12:00:00Z')).limit).toBe(250);
  });

  it('resetsAt is the next UTC midnight after now', () => {
    const plan = planDailyBudget(0, new Date('2026-09-27T23:59:59Z'));
    expect(plan.resetsAt).toBe('2026-09-28T00:00:00.000Z');
  });

  it('rejects a negative or non-integer usedBeforeRun as a programmer error', () => {
    expect(() => planDailyBudget(-1, new Date())).toThrow(RangeError);
    expect(() => planDailyBudget(1.5, new Date())).toThrow(RangeError);
  });
});

describe('startOfUtcDay', () => {
  it('truncates to 00:00 UTC of the same day', () => {
    expect(startOfUtcDay(new Date('2026-09-27T18:45:00Z')).toISOString()).toBe(
      '2026-09-27T00:00:00.000Z',
    );
  });
});

describe("classifyIngestStop: our exhausted counter or the server's 429, nothing else (AC7)", () => {
  it('classifies our own exhausted daily-budget counter as a client-daily-budget stop', () => {
    const error = new HttpDailyBudgetExhaustedError({
      host: KNOWN_HOSTS.openStates,
      limit: 250,
      used: 250,
      resetsAt: '2026-09-28T00:00:00.000Z',
    });
    expect(classifyIngestStop(error)).toEqual({
      kind: 'client-daily-budget',
      resetsAt: '2026-09-28T00:00:00.000Z',
    });
  });

  it('classifies a 429 that persisted across the minute-window wait as a server-daily-quota stop (M1-13)', () => {
    const exhaustion = new HttpRetryExhaustedError({
      endpoint: `GET https://${KNOWN_HOSTS.openStates}/bills`,
      reason: 'max-attempts',
      attempts: [
        {
          attempt: 1,
          startedAt: '2026-09-27T12:00:00Z',
          durationMs: 5,
          outcome: { kind: 'status', status: 429, retryAfterMs: null },
          delayBeforeNextMs: null,
        },
      ],
    });
    const error = new OpenStatesRateLimitPersistedError({
      endpoint: exhaustion.endpoint,
      waitedMs: 61_000,
      cause: exhaustion,
    });
    expect(classifyIngestStop(error)).toEqual({
      kind: 'server-daily-quota',
      endpoint: `GET https://${KNOWN_HOSTS.openStates}/bills`,
    });
    // The raw exhaustion itself never reaches here from the client; if it does, it is a failure.
    expect(classifyIngestStop(exhaustion)).toBeNull();
  });

  it('does not classify a 429 on an unrelated host as an Open States quota stop', () => {
    const error = new HttpRetryExhaustedError({
      endpoint: 'GET https://data.openstates.org/csv/latest/in.zip',
      reason: 'max-attempts',
      attempts: [
        {
          attempt: 1,
          startedAt: '2026-09-27T12:00:00Z',
          durationMs: 5,
          outcome: { kind: 'status', status: 429, retryAfterMs: null },
          delayBeforeNextMs: null,
        },
      ],
    });
    expect(classifyIngestStop(error)).toBeNull();
  });

  it('does not classify retries exhausted on a non-429 status (e.g. a persistent 503) as a quota stop', () => {
    const error = new HttpRetryExhaustedError({
      endpoint: `GET https://${KNOWN_HOSTS.openStates}/bills`,
      reason: 'max-attempts',
      attempts: [
        {
          attempt: 1,
          startedAt: '2026-09-27T12:00:00Z',
          durationMs: 5,
          outcome: { kind: 'status', status: 503, retryAfterMs: null },
          delayBeforeNextMs: null,
        },
      ],
    });
    expect(classifyIngestStop(error)).toBeNull();
  });

  it('does not classify an ordinary error as a quota stop (it must fail the run, not stop it cleanly)', () => {
    expect(classifyIngestStop(new Error('boom'))).toBeNull();
    expect(classifyIngestStop('not even an error')).toBeNull();
  });

  it('describeIngestStop renders a log-safe one-line reason for ingest_runs.error', () => {
    const description = describeIngestStop(
      { kind: 'client-daily-budget', resetsAt: '2026-09-28T00:00:00.000Z' },
      '2026-09-28T00:00:00.000Z',
    );
    expect(description).toContain('client-daily-budget');
    expect(description).toContain('2026-09-28T00:00:00.000Z');
  });
});
