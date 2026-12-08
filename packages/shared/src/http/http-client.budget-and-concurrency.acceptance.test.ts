import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import type { DailyBudgetUsage } from './daily-budget.js';
import { perSecond } from './host-policy.js';
import { createHttpClient } from './http-client.js';
import { HttpAbortedError, HttpDailyBudgetExhaustedError } from './http-errors.js';
import type { FetchFunction } from './http-types.js';

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

const okSchema = z.object({ ok: z.boolean() });

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(0);
});

afterEach(() => {
  vi.useRealTimers();
});

describe('per-host token bucket — two hosts stay independent under one client', () => {
  it("exhausting host A's burst never delays a concurrent request to host B", async () => {
    const timestamps: Record<string, number[]> = { 'host-a.test': [], 'host-b.test': [] };
    const fetch: FetchFunction = async (url) => {
      timestamps[url.hostname]?.push(Date.now());
      return jsonResponse({ ok: true });
    };
    const client = createHttpClient({
      fetch,
      hosts: {
        'host-a.test': { rateLimit: perSecond(1, 1) },
        'host-b.test': { rateLimit: perSecond(1, 1) },
      },
    });
    const a1 = client.getJson(new URL('https://host-a.test/1'), okSchema);
    const a2 = client.getJson(new URL('https://host-a.test/2'), okSchema); // must wait ~1000ms (A's burst is 1)
    const b1 = client.getJson(new URL('https://host-b.test/1'), okSchema); // B's own fresh burst: no wait
    await vi.runAllTimersAsync();
    await Promise.all([a1, a2, b1]);
    expect(timestamps['host-a.test']).toEqual([0, 1_000]);
    expect(timestamps['host-b.test']).toEqual([0]); // unaffected by host A's saturation
  });

  it("concurrent requests exceeding a host's burst are spaced by the refill interval, not rejected", async () => {
    const callTimestamps: number[] = [];
    const fetch: FetchFunction = async () => {
      callTimestamps.push(Date.now());
      return jsonResponse({ ok: true });
    };
    const client = createHttpClient({
      fetch,
      hosts: { 'burst-test.example': { rateLimit: perSecond(1, 2) } },
    });
    const requests = Array.from({ length: 5 }, (_, i) =>
      client.getJson(new URL(`https://burst-test.example/${i}`), okSchema),
    );
    await vi.runAllTimersAsync();
    const results = await Promise.all(requests);
    expect(results.every((result) => result.ok)).toBe(true);
    expect(callTimestamps).toEqual([0, 0, 1_000, 2_000, 3_000]);
  });
});

describe('429/503 pause combined with token-bucket debt (design §7: every in-flight caller waits)', () => {
  it('a 429 seen by one request pauses the shared host bucket for a concurrent request that never itself saw the 429', async () => {
    const callLog: { readonly host: string; readonly time: number }[] = [];
    const fetch: FetchFunction = async (url) => {
      callLog.push({ host: url.pathname, time: Date.now() });
      if (url.pathname === '/a' && callLog.filter((c) => c.host === '/a').length === 1) {
        return new Response('', { status: 429, headers: { 'retry-after': '10' } });
      }
      return jsonResponse({ ok: true });
    };
    // burst 1 so request B must queue behind A for the shared host's sole token.
    const client = createHttpClient({
      fetch,
      hosts: { 'shared-host.example': { rateLimit: perSecond(1, 1) } },
    });
    const a = client.getJson(new URL('https://shared-host.example/a'), okSchema);
    const b = client.getJson(new URL('https://shared-host.example/b'), okSchema);
    await vi.runAllTimersAsync();
    const [aResult, bResult] = await Promise.all([a, b]);
    expect(aResult.ok).toBe(true);
    expect(bResult.ok).toBe(true);
    const aCalls = callLog.filter((c) => c.host === '/a').map((c) => c.time);
    const bCalls = callLog.filter((c) => c.host === '/b').map((c) => c.time);
    // A's retry is gated by its own Retry-After, then queues behind B, which was already waiting:
    // burst 1 lets one request out when the pause lifts and the next one refill (1 s) later.
    expect(aCalls).toEqual([0, 11_000]);
    // B never received a 429, yet it must not proceed before the shared pause lifts: without the
    // shared-pause guarantee B would fire at ~1000 ms (its own token-refill wait only).
    expect(bCalls).toEqual([10_000]);
  });
});

describe('daily budget accounting integration (gate-1 decision 3)', () => {
  it('every attempt counts toward the budget, including ones that go on to be retried', async () => {
    const { fetch } = (() => {
      let call = 0;
      const fn: FetchFunction = async () => {
        call += 1;
        return call === 1 ? new Response('', { status: 503 }) : jsonResponse({ ok: true });
      };
      return { fetch: fn };
    })();
    const client = createHttpClient({
      fetch,
      random: () => 0,
      hosts: { 'v3.openstates.org': { dailyBudget: 10, rateLimit: perSecond(100, 100) } },
    });
    const url = new URL('https://v3.openstates.org/bills?per_page=20');
    const promise = client.getJson(url, okSchema);
    await vi.runAllTimersAsync();
    const result = await promise;
    expect(result.ok).toBe(true);
    expect(client.budgetUsage('v3.openstates.org')?.used).toBe(2); // both the 503 attempt and the retry
  });

  it('a slot is consumed even for an attempt that is later aborted by the caller', async () => {
    // A fetch that hangs until the request's own (merged) signal aborts, exactly like real fetch.
    const fetch: FetchFunction = (_url, init) =>
      new Promise<Response>((_resolve, reject) => {
        if (init.signal?.aborted === true) {
          reject(init.signal.reason);
          return;
        }
        init.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true });
      });
    const client = createHttpClient({
      fetch,
      hosts: { 'v3.openstates.org': { dailyBudget: 10, rateLimit: perSecond(100, 100) } },
    });
    const controller = new AbortController();
    const url = new URL('https://v3.openstates.org/bills?per_page=20');
    const promise = client.getJson(url, okSchema, { signal: controller.signal });
    const assertion = expect(promise).rejects.toBeInstanceOf(HttpAbortedError);
    controller.abort(new DOMException('cancelled', 'AbortError'));
    await vi.runAllTimersAsync();
    await assertion;
    // The one attempt made before the abort landed is still counted; nothing is rolled back.
    expect(client.budgetUsage('v3.openstates.org')?.used).toBe(1);
  });

  it('seeds "already consumed today" and calls onConsumed after every counted attempt', async () => {
    const fetch: FetchFunction = async () => jsonResponse({ ok: true });
    const seenUsage: number[] = [];
    const client = createHttpClient({
      fetch,
      hosts: { 'v3.openstates.org': { dailyBudget: 250, rateLimit: perSecond(100, 100) } },
      dailyBudgets: {
        'v3.openstates.org': {
          consumedToday: 200,
          onConsumed: (usage) => {
            seenUsage.push(usage.used);
          },
        },
      },
    });
    expect(client.budgetUsage('v3.openstates.org')?.used).toBe(200);
    await client.getJson(new URL('https://v3.openstates.org/bills?per_page=20'), okSchema);
    expect(seenUsage).toEqual([201]);
    expect(client.budgetUsage('v3.openstates.org')?.used).toBe(201);
  });

  it('exhausts before any network call once the (possibly overridden) limit is reached', async () => {
    let calls = 0;
    const fetch: FetchFunction = async () => {
      calls += 1;
      return jsonResponse({ ok: true });
    };
    const client = createHttpClient({
      fetch,
      hosts: { 'v3.openstates.org': { dailyBudget: 1, rateLimit: perSecond(100, 100) } },
    });
    const url = new URL('https://v3.openstates.org/bills?per_page=20');
    await client.getJson(url, okSchema);
    expect(calls).toBe(1);
    await expect(client.getJson(url, okSchema)).rejects.toBeInstanceOf(
      HttpDailyBudgetExhaustedError,
    );
    expect(calls).toBe(1); // the second call never touched the network
  });

  it('fails fast at client construction when dailyBudgets names a host whose policy has no budget', () => {
    expect(() =>
      createHttpClient({
        fetch: (async () => jsonResponse({})) as FetchFunction,
        dailyBudgets: { 'api.congress.gov': { consumedToday: 1 } }, // congress.gov has dailyBudget: null
      }),
    ).toThrow(RangeError);
  });

  it('ADVERSARIAL: an abort landing during the onConsumed budget callback still ends the request as aborted', async () => {
    const controller = new AbortController();
    let fetchCalls = 0;
    const fetch: FetchFunction = async () => {
      fetchCalls += 1;
      return jsonResponse({ ok: true }); // would succeed if the abort were somehow lost
    };
    const client = createHttpClient({
      fetch,
      hosts: { 'v3.openstates.org': { dailyBudget: 10, rateLimit: perSecond(100, 100) } },
      dailyBudgets: {
        'v3.openstates.org': {
          onConsumed: () => {
            controller.abort(new DOMException('cancelled', 'AbortError'));
          },
        },
      },
    });
    const url = new URL('https://v3.openstates.org/bills?per_page=20');
    const promise = client.getJson(url, okSchema, { signal: controller.signal });
    const assertion = expect(promise).rejects.toThrow();
    await vi.runAllTimersAsync();
    await assertion;
    await promise.catch((error: unknown) => {
      // Whatever the exact typed error, it must be the abort, not a stray success or a hang.
      expect(error).toBeInstanceOf(HttpAbortedError);
    });
    // M1-12: consume(signal) races onConsumed against the signal, so an abort during the callback
    // ends the request before the rate limiter and fetch are reached (before M1-12, at most one).
    expect(fetchCalls).toBe(0);
    expect(client.budgetUsage('v3.openstates.org')?.used).toBe(1);
  });

  it('M1-12 AC3: an onConsumed that hangs cannot outlive an abort; the slot stays counted', async () => {
    let fetchCalls = 0;
    const fetch: FetchFunction = async () => {
      fetchCalls += 1;
      return jsonResponse({ ok: true });
    };
    const client = createHttpClient({
      fetch,
      dailyBudgets: {
        'v3.openstates.org': {
          consumedToday: 240,
          // A stalled database write: never settles.
          onConsumed: () => new Promise<void>(() => undefined),
        },
      },
    });
    const controller = new AbortController();
    const url = new URL('https://v3.openstates.org/bills?per_page=20');
    let endedAt: number | null = null;
    const outcome = client.getJson(url, okSchema, { signal: controller.signal }).then(
      () => 'resolved',
      (error: unknown) => {
        endedAt = Date.now();
        return error;
      },
    );
    setTimeout(() => controller.abort(new DOMException('cancelled', 'AbortError')), 3_000);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(await outcome).toBeInstanceOf(HttpAbortedError);
    expect(endedAt).toBe(3_000);
    expect(fetchCalls).toBe(0);
    // No refund (gate-1 Q1): the slot taken before the abort stays counted.
    expect(client.budgetUsage('v3.openstates.org')?.used).toBe(241);
  });

  it('M1-12 AC3/AC5: a request aborted while queued keeps its slot, and the next request is not delayed by it', async () => {
    const sentAt: number[] = [];
    const fetch: FetchFunction = async () => {
      sentAt.push(Date.now());
      return jsonResponse({ ok: true });
    };
    // Open States defaults: 10/min, burst 1 (M1-13 R1), 250/day.
    const client = createHttpClient({ fetch });
    const url = new URL('https://v3.openstates.org/bills?per_page=20');
    const first = client.getJson(url, okSchema);
    const controller = new AbortController();
    const queued = client.getJson(url, okSchema, { signal: controller.signal }).then(
      () => 'resolved',
      (error: unknown) => error,
    );
    const third = client.getJson(url, okSchema);
    await vi.advanceTimersByTimeAsync(2_000);
    controller.abort(new DOMException('cancelled', 'AbortError'));
    await vi.runAllTimersAsync();
    expect(await queued).toBeInstanceOf(HttpAbortedError);
    expect((await first).ok).toBe(true);
    expect((await third).ok).toBe(true);
    // The third request takes the abandoned 6 s slot instead of waiting until 12 s.
    expect(sentAt).toEqual([0, 6_000]);
    // No refund (gate-1 Q1): the queued request's slot stays counted.
    expect(client.budgetUsage('v3.openstates.org')?.used).toBe(3);
  });

  it('M1-12 AC4: budget before limiter — every slot is taken at once, each fetch waits for its rate-limit slot', async () => {
    const sentAt: number[] = [];
    const consumedAt: number[] = [];
    const fetch: FetchFunction = async () => {
      sentAt.push(Date.now());
      return jsonResponse({ ok: true });
    };
    const client = createHttpClient({
      fetch,
      dailyBudgets: {
        'v3.openstates.org': { onConsumed: () => void consumedAt.push(Date.now()) },
      },
    });
    const url = new URL('https://v3.openstates.org/bills?per_page=20');
    const requests = Array.from({ length: 3 }, () => client.getJson(url, okSchema));
    await vi.runAllTimersAsync();
    await Promise.all(requests);
    expect(consumedAt).toEqual([0, 0, 0]);
    expect(sentAt).toEqual([0, 6_000, 12_000]);
  });

  it('M1-12 AC7: requests either side of two UTC midnights report their own day, each restarting the count', async () => {
    vi.setSystemTime(Date.parse('2026-10-03T23:59:59.000Z'));
    const fetch: FetchFunction = async () => jsonResponse({ ok: true });
    const usages: DailyBudgetUsage[] = [];
    const client = createHttpClient({
      fetch,
      dailyBudgets: {
        'v3.openstates.org': {
          consumedToday: 249,
          onConsumed: (usage) => void usages.push(usage),
        },
      },
    });
    const url = new URL('https://v3.openstates.org/bills?per_page=20');
    for (const at of [
      '2026-10-03T23:59:59.000Z',
      '2026-10-04T00:00:01.000Z',
      '2026-10-05T00:00:01.000Z',
    ]) {
      vi.setSystemTime(Date.parse(at));
      const result = client.getJson(url, okSchema);
      await vi.runAllTimersAsync();
      expect((await result).ok).toBe(true);
    }
    expect(usages.map((usage) => [usage.utcDay, usage.used, usage.resetsAt])).toEqual([
      ['2026-10-03', 250, '2026-10-04T00:00:00.000Z'],
      ['2026-10-04', 1, '2026-10-05T00:00:00.000Z'],
      ['2026-10-05', 1, '2026-10-06T00:00:00.000Z'],
    ]);
  });

  it('a rejecting onConsumed fails the request with that rejection (a lost persistence write is never silent)', async () => {
    const writeFailure = new Error('database unavailable');
    const fetch: FetchFunction = async () => jsonResponse({ ok: true });
    const client = createHttpClient({
      fetch,
      hosts: { 'v3.openstates.org': { dailyBudget: 10, rateLimit: perSecond(100, 100) } },
      dailyBudgets: { 'v3.openstates.org': { onConsumed: () => Promise.reject(writeFailure) } },
    });
    const url = new URL('https://v3.openstates.org/bills?per_page=20');
    await expect(client.getJson(url, okSchema)).rejects.toBe(writeFailure);
  });
});
