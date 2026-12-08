/**
 * Acceptance test for AC7's rate-limit half ("Client enforces 10/min"), derived from
 * docs/design/M1-06-open-states.md §3.3/§6.2/§8.1 test plan ("real createHttpClient, fake fetch, fake
 * timers: 12 page requests start at 0, 0, 6, 12, … s", now 0, 6, 12, … s: M1-12 adopted M1-13 R1, burst
 * 1), independently of the implementer's own tests.
 * `open-states-client.ts` delegates all rate-limit/budget enforcement to the injected `HttpClient`
 * (confirmed by reading the source directly), so this composes the real `createHttpClient` — which
 * owns the 10/min, burst-1 token bucket for `v3.openstates.org` — with the real `createOpenStatesClient`
 * and a fake `fetch`, exactly as the design's test plan specifies. No fixture files or network I/O are
 * used at all.
 */
import { createHttpClient, createSecret, type FetchFunction } from '@just-us/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createOpenStatesClient } from './open-states-client.js';

describe('AC7: 10 requests/minute with a burst of 1 (real createHttpClient + fake fetch + fake timers)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('paces 12 sequential bill pages at 0, 6, 12, ... seconds', async () => {
    const start = Date.now();
    const timestamps: number[] = [];
    const fakeFetch: FetchFunction = async (url) => {
      timestamps.push(Date.now() - start);
      const page = Number(url.searchParams.get('page') ?? '1');
      const body = JSON.stringify({
        results: [],
        pagination: { per_page: 20, page, max_page: 12, total_items: 0 },
      });
      return new Response(body, { status: 200, headers: { 'content-type': 'application/json' } });
    };
    // v3.openstates.org's rate limit (10/min, burst 1) comes from @just-us/shared's own registered
    // host policy: no override is passed here, matching how the real CLI builds its client.
    const http = createHttpClient({ fetch: fakeFetch });
    const client = createOpenStatesClient({
      http,
      apiKey: createSecret('OPENSTATES_API_KEY', 'fake-key-for-pacing-test-only'),
    });

    const drain = (async (): Promise<void> => {
      for await (const page of client.listBills({ kind: 'session', session: '2026' })) {
        if (page.page >= page.maxPage) {
          break;
        }
      }
    })();
    await vi.advanceTimersByTimeAsync(120_000);
    await drain;

    expect(timestamps).toHaveLength(12);
    expect(timestamps[0]).toBe(0);
    expect(timestamps[1]).toBe(6_000); // burst 1 (M1-12, M1-13 R1): the second waits one refill
    for (let index = 1; index < timestamps.length; index += 1) {
      expect(timestamps[index]).toBe(6_000 * index); // one token every 6s (10/min)
    }
  });

  it('the daily budget is exhausted before any 251st request would be sent (a much smaller cap makes this fast to prove)', async () => {
    let requestCount = 0;
    const fakeFetch: FetchFunction = async (url) => {
      requestCount += 1;
      const page = Number(url.searchParams.get('page') ?? '1');
      const body = JSON.stringify({
        results: [],
        pagination: { per_page: 20, page, max_page: 5, total_items: 0 },
      });
      return new Response(body, { status: 200, headers: { 'content-type': 'application/json' } });
    };
    const http = createHttpClient({
      fetch: fakeFetch,
      hosts: { 'v3.openstates.org': { dailyBudget: 3 } },
    });
    const client = createOpenStatesClient({
      http,
      apiKey: createSecret('OPENSTATES_API_KEY', 'fake-key-for-budget-test-only'),
    });

    const drain = (async (): Promise<unknown> => {
      const errors: unknown[] = [];
      try {
        for await (const _page of client.listBills({ kind: 'session', session: '2026' })) {
          // consume all 5 pages if allowed
        }
      } catch (error) {
        errors.push(error);
      }
      return errors;
    })();
    const errors = (await vi
      .advanceTimersByTimeAsync(60_000)
      .then(() => drain)) as readonly unknown[];

    expect(requestCount).toBe(3); // stopped before a 4th request was ever sent
    expect(errors).toHaveLength(1);
    expect((errors[0] as Error).name).toBe('HttpDailyBudgetExhaustedError');
  });
});
