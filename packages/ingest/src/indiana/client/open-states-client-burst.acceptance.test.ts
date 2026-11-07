/**
 * M1-13 R1, adopted by M1-12 (tester's view): through the real shared HTTP client and the real
 * Open States client, departures are 0, 6, 12, ... s and no 60 s window ever holds more than 10.
 */
import { createHttpClient, createSecret, type FetchFunction } from '@just-us/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createOpenStatesClient } from './open-states-client.js';

const PAGES = 27;
const MINUTE_MS = 60_000;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-10-03T12:00:00.000Z'));
});
afterEach(() => {
  vi.useRealTimers();
});

describe('Open States client pacing: burst 1', () => {
  it('27 pages leave at 0, 6, ..., 156 s and never more than 10 start inside any one-minute window', async () => {
    const start = Date.now();
    const departures: number[] = [];
    const fakeFetch: FetchFunction = async (url) => {
      departures.push(Date.now() - start);
      const page = Number(url.searchParams.get('page') ?? '1');
      return new Response(
        JSON.stringify({
          results: [],
          pagination: { per_page: 20, page, max_page: PAGES, total_items: 0 },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    };
    const client = createOpenStatesClient({
      http: createHttpClient({ fetch: fakeFetch }),
      apiKey: createSecret('OPENSTATES_API_KEY', 'fake-key-for-pacing-test-only'),
    });
    const drained = (async (): Promise<void> => {
      for await (const page of client.listBills({ kind: 'session', session: '2026' })) {
        if (page.page >= page.maxPage) {
          break;
        }
      }
    })();
    await vi.advanceTimersByTimeAsync(PAGES * 6_000 + 1_000);
    await drained;
    expect(departures).toEqual(Array.from({ length: PAGES }, (_, index) => index * 6_000));
    for (const from of departures) {
      const inWindow = departures.filter((at) => at >= from && at < from + MINUTE_MS);
      expect(inWindow.length).toBeLessThanOrEqual(10);
    }
  });
});
