/**
 * Acceptance tests for the Congress.gov client (AC5), independent of the implementer's own tests:
 * the key travels only as a header, every request is built locally (never `pagination.next`, which
 * research records as carrying an unencoded space), paging stops exactly at the announced count, and
 * two adversarial transports (a transient 429 and a 30x redirect) are handled the way the shared
 * HTTP client (M1-03) is documented to handle them, without the ingest layer breaking or double-
 * retrying.
 */
import { type Clock, createHttpClient, type FetchFunction, HttpMissError } from '@just-us/shared';
import { describe, expect, it } from 'vitest';
import {
  createReplayFetch,
  createReplayHttpClient,
  FROZEN_CLOCK,
  TEST_API_KEY,
} from '../testing/federal-fixtures.js';
import { API_KEY_HEADER, createCongressGovClient } from './congress-gov-client.js';
import {
  billSubresourceUrl,
  billUrl,
  houseVoteMembersUrl,
  memberLegislationUrl,
  memberUrl,
  stateMembersUrl,
} from './congress-gov-urls.js';

const HR5103 = { congress: 119, type: 'hr', number: 5103 } as const;

describe('createCongressGovClient: key handling and URL discipline (AC5)', () => {
  it('sends the key as X-Api-Key on every kind of call, and never in the URL', async () => {
    const replay = createReplayHttpClient();
    const client = createCongressGovClient({ http: replay.http, apiKey: TEST_API_KEY });
    await client.listStateMembers(119, 'IN');
    await client.getMember('B001299');
    await client.listMemberLegislation('B001299', 'sponsored');
    await client.getBill(HR5103);
    await client.getHouseVotePage(119, 2, 0);
    await client.getHouseVoteMembers(119, 2, 100);

    expect(replay.requestedUrls.length).toBeGreaterThanOrEqual(6);
    expect(replay.requestHeaders).toHaveLength(replay.requestedUrls.length);
    for (const headers of replay.requestHeaders) {
      expect(headers.get(API_KEY_HEADER)).toBe(TEST_API_KEY.reveal());
    }
    const secret = TEST_API_KEY.reveal();
    for (const href of replay.requestedUrls) {
      expect(href).not.toContain(secret);
      expect(href.toLowerCase()).not.toMatch(/[?&]api_key=/);
    }
  });

  it('never requests a URL a builder would not produce: format=json last, fixed order, no space', async () => {
    const replay = createReplayHttpClient();
    const client = createCongressGovClient({ http: replay.http, apiKey: TEST_API_KEY });
    await client.listStateMembers(119, 'IN');
    await client.listMemberLegislation('B001307', 'cosponsored');
    await client.listBillActions({ congress: 119, type: 'hr', number: 1 });
    await client.getHouseVotePage(119, 1, 0);

    for (const href of replay.requestedUrls) {
      const url = new URL(href);
      const names = [...url.searchParams.keys()];
      // `pagination.next` is documented to carry an unencoded space; a URL built by the client
      // must never contain one, whichever host it targets.
      expect(href).not.toContain(' ');
      expect(names.at(-1)).toBe('format');
      expect(url.searchParams.get('format')).toBe('json');
      expect(names.some((name) => name.toLowerCase().includes('key'))).toBe(false);
    }
    // Every href above is one this test itself asked for through a public method, and it still
    // replayed successfully — a URL the builders would not produce has no fixture and throws
    // (see the 'fails loudly' case below), so a passing run here is itself proof of local building.
    expect(replay.requestedUrls).toEqual(
      expect.arrayContaining([
        stateMembersUrl(119, 'IN', { offset: 0, limit: 250 }).href,
        memberLegislationUrl('B001307', 'cosponsored', { offset: 0, limit: 250 }).href,
      ]),
    );
  });

  it('paginates locally and stops exactly at pagination.count (H.R. 5103: 4 cosponsors, pageSize 2)', async () => {
    const replay = createReplayHttpClient();
    const client = createCongressGovClient({
      http: replay.http,
      apiKey: TEST_API_KEY,
      pageSize: 2,
    });
    const cosponsors = await client.listBillCosponsors(HR5103);
    expect(cosponsors.items).toHaveLength(4);
    expect(cosponsors.pages).toBe(2);
    const onlyCosponsorRequests = replay.requestedUrls.filter((href) =>
      href.includes('/cosponsors'),
    );
    expect(onlyCosponsorRequests).toEqual([
      billSubresourceUrl(HR5103, 'cosponsors', { offset: 0, limit: 2 }).href,
      billSubresourceUrl(HR5103, 'cosponsors', { offset: 2, limit: 2 }).href,
    ]);
    // Never the default page size once an explicit, smaller one is configured.
    expect(onlyCosponsorRequests.some((href) => href.includes('limit=250'))).toBe(false);
  });
});

describe('createCongressGovClient: adversarial transports', () => {
  it('a transient 429 with Retry-After is retried under the hood and the item still succeeds', async () => {
    const target = memberUrl('B001299').href;
    const baseFetch = createReplayFetch().fetch;
    let targetCalls = 0;
    const fetchWithOneRetry: FetchFunction = (url, init) => {
      if (url.href === target) {
        targetCalls += 1;
        if (targetCalls === 1) {
          return Promise.resolve(
            new Response('', {
              status: 429,
              headers: { 'retry-after': '2', 'content-type': 'text/plain' },
            }),
          );
        }
      }
      return baseFetch(url, init);
    };
    const sleeps: number[] = [];
    const trackingClock: Clock = {
      now: FROZEN_CLOCK.now,
      sleep: (ms) => {
        sleeps.push(ms);
        return Promise.resolve();
      },
    };
    const http = createHttpClient({
      fetch: fetchWithOneRetry,
      clock: trackingClock,
      random: () => 0,
    });
    const client = createCongressGovClient({ http, apiKey: TEST_API_KEY });

    const detail = await client.getMember('B001299');

    expect(detail.value.bioguideId).toBe('B001299');
    // Fetched twice: the 429, then the real (replayed) response.
    expect(targetCalls).toBe(2);
    // The client backed off instead of hammering the host immediately.
    expect(sleeps.some((ms) => ms > 0)).toBe(true);
  });

  it('a 30x redirect is a typed not-found miss, not a thrown error, on a call that returns a Result', async () => {
    const replay = createReplayHttpClient({
      faults: new Map([[houseVoteMembersUrl(119, 2, 100).href, 302]]),
    });
    const client = createCongressGovClient({ http: replay.http, apiKey: TEST_API_KEY });

    const result = await client.getHouseVoteMembers(119, 2, 100);

    expect(result.ok).toBe(false);
    expect(result.ok ? undefined : result.error).toMatchObject({
      kind: 'not-found',
      reason: 'redirect',
    });
  });

  it('a 30x redirect on a single-resource call throws HttpMissError (the caller decides the blast radius)', async () => {
    const replay = createReplayHttpClient({ faults: new Map([[billUrl(HR5103).href, 307]]) });
    const client = createCongressGovClient({ http: replay.http, apiKey: TEST_API_KEY });

    const failure = await client.getBill(HR5103).catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(HttpMissError);
  });
});
