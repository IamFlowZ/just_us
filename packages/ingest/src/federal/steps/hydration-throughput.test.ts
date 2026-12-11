/**
 * M1-13 U2 (AC2): why four bills at a time make a full hydration rate-bound. A real HttpClient with
 * `--rate 15000` pacing for api.congress.gov, a fake fetch that answers after 500 ms (the observed
 * latency, research §7.2 item 3), and vi fake timers. Each "bill" is four sequential requests, as a
 * hydration is (detail, then its sub-resources). Design §4.4 scales the result to the 119th's
 * ≈ 13,100 requests: ≈ 52 min at concurrency 4, ≈ 1.8 h sequentially.
 */
import { createHttpClient, type FetchFunction, KNOWN_HOSTS } from '@just-us/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import {
  congressGovHostOverrides,
  congressGovPacing,
} from '../congress-gov/congress-gov-pacing.js';
import { BILL_HYDRATION_CONCURRENCY } from './bills-step.js';
import { forEachConcurrently } from './for-each-concurrently.js';

const LATENCY_MS = 500;
const BILLS = 200;
const REQUESTS_PER_BILL = 4;
const RATE = 15_000;
const BURST = 10;
const WINDOW_MS = 60_000;
const anySchema = z.object({}).loose();

/** Hydrates BILLS fake bills `concurrency` at a time; returns the elapsed time and each request's start. */
async function hydrate(concurrency: number): Promise<{
  readonly elapsedMs: number;
  readonly starts: readonly number[];
}> {
  const starts: number[] = [];
  const fetch: FetchFunction = (url) => {
    starts.push(Date.now());
    return new Promise((resolve) => {
      setTimeout(
        () =>
          resolve(
            new Response(JSON.stringify({ url: url.pathname }), {
              status: 200,
              headers: { 'content-type': 'application/json' },
            }),
          ),
        LATENCY_MS,
      );
    });
  };
  const http = createHttpClient({
    fetch,
    random: () => 0,
    hosts: congressGovHostOverrides(congressGovPacing(RATE)),
  });
  const bills = Array.from({ length: BILLS }, (_, index) => index);
  const startedAt = Date.now();
  let finishedAt = startedAt;
  const done = forEachConcurrently(
    bills,
    concurrency,
    async (bill) => {
      for (let request = 0; request < REQUESTS_PER_BILL; request += 1) {
        await http.getJson(
          new URL(`https://${KNOWN_HOSTS.congressGov}/v3/bill/119/hr/${bill}/part/${request}`),
          anySchema,
        );
      }
      finishedAt = Date.now();
    },
    (error) => {
      throw new Error(`unexpected dropped rejection: ${String(error)}`);
    },
  );
  await vi.runAllTimersAsync();
  await done;
  return { elapsedMs: finishedAt - startedAt, starts };
}

describe('hydration throughput at --rate 15000 (design §4.4)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-10-02T00:00:00.000Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('four bills at a time stay rate-bound: 800 requests in about 800 / (15,000/h) seconds', async () => {
    const { elapsedMs, starts } = await hydrate(BILL_HYDRATION_CONCURRENCY);
    const total = BILLS * REQUESTS_PER_BILL;
    expect(starts).toHaveLength(total);
    const rateBoundMs = (total / (RATE / 3_600)) * 1_000;
    expect(elapsedMs).toBeLessThanOrEqual(rateBoundMs * 1.05);
    // The pacing holds: no 60 s window carries more than the burst plus a minute of tokens.
    const sorted = starts.toSorted((left, right) => left - right);
    let windowStart = 0;
    for (let index = 0; index < sorted.length; index += 1) {
      while ((sorted[index] ?? 0) - (sorted[windowStart] ?? 0) >= WINDOW_MS) {
        windowStart += 1;
      }
      expect(index - windowStart + 1).toBeLessThanOrEqual(BURST + (RATE / 3_600) * 60);
    }
  });

  it('one bill at a time is latency-bound: at least 800 × 500 ms', async () => {
    const { elapsedMs } = await hydrate(1);
    expect(elapsedMs).toBeGreaterThanOrEqual(BILLS * REQUESTS_PER_BILL * LATENCY_MS);
  });

  it('pins the production concurrency', () => {
    expect(BILL_HYDRATION_CONCURRENCY).toBe(4);
  });
});
