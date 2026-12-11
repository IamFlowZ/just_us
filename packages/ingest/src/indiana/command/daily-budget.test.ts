import {
  type HttpAttempt,
  HttpDailyBudgetExhaustedError,
  HttpRetryExhaustedError,
  HttpStatusError,
} from '@just-us/shared';
import { describe, expect, it } from 'vitest';
import { OpenStatesRateLimitPersistedError } from '../errors.js';
import {
  classifyIngestStop,
  describeIngestStop,
  planDailyBudget,
  remainingRequestsToday,
  startOfUtcDay,
} from './daily-budget.js';

describe('remainingRequestsToday', () => {
  const plan = planDailyBudget(200, new Date('2026-09-27T23:50:00.000Z'));

  it("is the plan's remaining minus this process's requests while the plan's day lasts", () => {
    expect(remainingRequestsToday(plan, 30, new Date('2026-09-27T23:59:59.999Z'))).toBe(20);
    expect(remainingRequestsToday(plan, 80, new Date('2026-09-27T23:59:59.999Z'))).toBe(0);
  });

  it('after midnight UTC, is the full limit minus the requests since midnight', () => {
    expect(plan.resetsAt).toBe('2026-09-28T00:00:00.000Z');
    expect(remainingRequestsToday(plan, 0, new Date('2026-09-28T00:00:00.000Z'))).toBe(250);
    expect(remainingRequestsToday(plan, 12, new Date('2026-09-28T00:10:00.000Z'))).toBe(238);
  });
});

function attempt(outcome: HttpAttempt['outcome']): HttpAttempt {
  return {
    attempt: 1,
    startedAt: '2026-09-27T23:10:00.000Z',
    durationMs: 120,
    outcome,
    delayBeforeNextMs: null,
  };
}

function exhausted(endpoint: string, status: number): HttpRetryExhaustedError {
  return new HttpRetryExhaustedError({
    endpoint,
    reason: 'max-attempts',
    attempts: [
      { ...attempt({ kind: 'status', status, retryAfterMs: null }), delayBeforeNextMs: 1_000 },
      attempt({ kind: 'status', status, retryAfterMs: null }),
    ],
  });
}

const BILLS_ENDPOINT = 'GET https://v3.openstates.org/bills?jurisdiction=in&session=2026&page=3';

describe('planDailyBudget', () => {
  it('leaves 250 minus what today’s earlier runs spent, and resets at the next 00:00 UTC', () => {
    expect(planDailyBudget(11, new Date('2026-09-27T23:08:54Z'))).toEqual({
      limit: 250,
      usedBeforeRun: 11,
      remaining: 239,
      resetsAt: '2026-09-28T00:00:00.000Z',
    });
  });

  it('never goes below zero and honours a different limit', () => {
    expect(planDailyBudget(300, new Date('2026-09-27T12:00:00Z')).remaining).toBe(0);
    expect(planDailyBudget(10, new Date('2026-09-27T12:00:00Z'), 1_000).remaining).toBe(990);
  });

  it('rejects a negative or fractional count as a programmer error', () => {
    expect(() => planDailyBudget(-1, new Date())).toThrow(RangeError);
    expect(() => planDailyBudget(1.5, new Date())).toThrow(RangeError);
  });

  it('counts runs from 00:00 UTC of the current day', () => {
    expect(startOfUtcDay(new Date('2026-09-27T23:59:59.999Z')).toISOString()).toBe(
      '2026-09-27T00:00:00.000Z',
    );
    // 20:30 in Indianapolis on the 27th is already the 28th in UTC.
    expect(startOfUtcDay(new Date('2026-09-27T20:30:00-04:00')).toISOString()).toBe(
      '2026-09-28T00:00:00.000Z',
    );
  });
});

describe('classifyIngestStop', () => {
  it('stops cleanly when our own daily counter is spent', () => {
    const error = new HttpDailyBudgetExhaustedError({
      host: 'v3.openstates.org',
      limit: 250,
      used: 250,
      resetsAt: '2026-09-28T00:00:00.000Z',
    });
    expect(classifyIngestStop(error)).toEqual({
      kind: 'client-daily-budget',
      resetsAt: '2026-09-28T00:00:00.000Z',
    });
  });

  it('stops cleanly when Open States still answers 429 after a minute-window wait', () => {
    const persisted = new OpenStatesRateLimitPersistedError({
      endpoint: BILLS_ENDPOINT,
      waitedMs: 61_000,
      cause: exhausted(BILLS_ENDPOINT, 429),
    });
    expect(classifyIngestStop(persisted)).toEqual({
      kind: 'server-daily-quota',
      endpoint: BILLS_ENDPOINT,
    });
  });

  it('a raw 429 exhaustion is no longer a stop: it bypassed the client and fails loudly (M1-13)', () => {
    expect(classifyIngestStop(exhausted(BILLS_ENDPOINT, 429))).toBeNull();
  });

  it('treats anything else as a failure', () => {
    expect(classifyIngestStop(exhausted(BILLS_ENDPOINT, 503))).toBeNull();
    expect(
      classifyIngestStop(exhausted('GET https://api.congress.gov/v3/bill/119', 429)),
    ).toBeNull();
    expect(
      classifyIngestStop(
        new HttpRetryExhaustedError({
          endpoint: BILLS_ENDPOINT,
          reason: 'max-attempts',
          attempts: [attempt({ kind: 'timeout', timeoutMs: 60_000 })],
        }),
      ),
    ).toBeNull();
    expect(
      classifyIngestStop(
        new HttpStatusError({
          endpoint: BILLS_ENDPOINT,
          status: 401,
          headers: {},
          bodyPreview: '',
        }),
      ),
    ).toBeNull();
    expect(classifyIngestStop(new Error('boom'))).toBeNull();
    expect(classifyIngestStop('not an error')).toBeNull();
  });

  it('describes a stop for ingest_runs.error', () => {
    expect(
      describeIngestStop(
        { kind: 'client-daily-budget', resetsAt: '2026-09-28T00:00:00.000Z' },
        'unused',
      ),
    ).toBe('client-daily-budget; resets at 2026-09-28T00:00:00.000Z');
    expect(
      describeIngestStop(
        { kind: 'server-daily-quota', endpoint: BILLS_ENDPOINT },
        '2026-09-28T00:00:00.000Z',
      ),
    ).toBe(`server-daily-quota on ${BILLS_ENDPOINT}; resets at 2026-09-28T00:00:00.000Z`);
  });
});
