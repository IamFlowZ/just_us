import { type HttpClient, HttpMissError, HttpSchemaMismatchError } from '@just-us/shared';
import { describe, expect, it, vi } from 'vitest';
import type { ZodType } from 'zod';
import { createSenateGovClient } from './senate-gov-client.js';
import { ROLL_CALL_VOTE_NOT_AVAILABLE_URL, rollCallVoteUrl } from './senate-gov-urls.js';
import { readRecordedExchange } from './testing/fixture-documents.js';
import {
  conditionalFetch,
  createTestHttpClient,
  observeRequests,
  replayFixtures,
  routeFetch,
} from './testing/test-http.js';

/** Wraps an HttpClient so every schema handed to getXml reports whether it was used. */
function withSchemaSpy(http: HttpClient, onParse: () => void): HttpClient {
  return {
    ...http,
    getXml: <T>(url: URL, schema: ZodType<T>, options?: Parameters<HttpClient['getXml']>[2]) =>
      http.getXml(
        url,
        new Proxy(schema, {
          get(target, property, receiver): unknown {
            if (property === 'safeParse' || property === 'parse') {
              onParse();
            }
            return Reflect.get(target, property, receiver);
          },
        }),
        options,
      ),
  };
}

/** Serves the recorded 200 text/html "not available" page for every request. */
function htmlPageFetch(): (url: URL, init: RequestInit) => Promise<Response> {
  const page = readRecordedExchange(new URL(ROLL_CALL_VOTE_NOT_AVAILABLE_URL));
  return () =>
    Promise.resolve(
      new Response(page.response.body, {
        status: page.response.status,
        headers: page.response.headers,
      }),
    );
}

describe('SenateGovClient', () => {
  it('fetches and validates the menu, a detail and the cvc file', async () => {
    const client = createSenateGovClient(createTestHttpClient(replayFixtures()));
    const menu = await client.getVoteMenu(119, 2, null);
    const detail = await client.getRollCallVote(119, 2, 244);
    const cvc = await client.getCvcMemberData();
    expect(menu.kind === 'fetched' && menu.document.vote_summary.congress).toBe('119');
    expect(menu.kind === 'fetched' && menu.meta.headers['last-modified']).toBe(
      'Thu, 24 Sep 2026 19:16:59 GMT',
    );
    expect(detail.kind === 'fetched' && detail.document.roll_call_vote.vote_number).toBe('244');
    expect(cvc.kind === 'fetched' && cvc.document.senators.senator).toHaveLength(4);
  });

  it('forces arrays for one-element lists', async () => {
    const client = createSenateGovClient(createTestHttpClient(replayFixtures()));
    const menu = await client.getVoteMenu(119, 1, null);
    const detail = await client.getRollCallVote(119, 2, 241);
    expect(
      menu.kind === 'fetched' &&
        menu.document.vote_summary.votes !== '' &&
        menu.document.vote_summary.votes.vote.length,
    ).toBe(1);
    expect(detail.kind === 'fetched' && detail.document.roll_call_vote.document?.length).toBe(1);
    expect(detail.kind === 'fetched' && detail.document.roll_call_vote.amendment?.length).toBe(1);
  });

  it('sends If-Modified-Since and maps a 304 to not-modified', async () => {
    const observed = observeRequests(conditionalFetch(replayFixtures()));
    const client = createSenateGovClient(createTestHttpClient(observed.fetch));
    const lastModified = new Date('Thu, 24 Sep 2026 19:16:59 GMT');
    const outcome = await client.getVoteMenu(119, 2, lastModified);
    expect(outcome.kind).toBe('not-modified');
    expect(observed.requests()).toEqual([
      {
        url: 'https://www.senate.gov/legislative/LIS/roll_call_lists/vote_menu_119_2.xml',
        ifModifiedSince: 'Thu, 24 Sep 2026 19:16:59 GMT',
      },
    ]);
    const changed = await client.getVoteMenu(119, 2, new Date(lastModified.getTime() - 1_000));
    expect(changed.kind).toBe('fetched');
  });

  it('treats a redirected detail as not-found without parsing anything', async () => {
    const parse = vi.fn();
    const client = createSenateGovClient(
      withSchemaSpy(createTestHttpClient(replayFixtures()), parse),
    );
    const outcome = await client.getRollCallVote(119, 2, 999);
    expect(outcome).toMatchObject({
      kind: 'not-found',
      location: ROLL_CALL_VOTE_NOT_AVAILABLE_URL,
    });
    expect(outcome.meta.status).toBe(301);
    expect(parse).not.toHaveBeenCalled();
  });

  it('treats a redirected (future) menu as not-found without parsing anything', async () => {
    const parse = vi.fn();
    const client = createSenateGovClient(
      withSchemaSpy(createTestHttpClient(replayFixtures()), parse),
    );
    const outcome = await client.getVoteMenu(120, 1, null);
    expect(outcome).toMatchObject({
      kind: 'not-found',
      location: 'https://www.senate.gov/pagelayout/general/one_item_and_teasers/file_not_found.htm',
    });
    expect(parse).not.toHaveBeenCalled();
  });

  it('throws HttpMissError for a 200 HTML page served in place of XML, never parsing it', async () => {
    const parse = vi.fn();
    const fetch = routeFetch(
      new Map([[rollCallVoteUrl(119, 2, 244).href, htmlPageFetch()]]),
      replayFixtures(),
    );
    const client = createSenateGovClient(withSchemaSpy(createTestHttpClient(fetch), parse));
    const failure = await client.getRollCallVote(119, 2, 244).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(HttpMissError);
    expect(failure instanceof HttpMissError && failure.miss.kind).toBe('unexpected-content');
    expect(parse).not.toHaveBeenCalled();
  });

  it('surfaces a schema mismatch as HttpSchemaMismatchError', async () => {
    const fetch = routeFetch(
      new Map([
        [
          rollCallVoteUrl(119, 2, 244).href,
          () =>
            Promise.resolve(
              new Response('<roll_call_vote><congress>119</congress></roll_call_vote>', {
                status: 200,
                headers: { 'content-type': 'text/xml' },
              }),
            ),
        ],
      ]),
      replayFixtures(),
    );
    const client = createSenateGovClient(createTestHttpClient(fetch));
    await expect(client.getRollCallVote(119, 2, 244)).rejects.toBeInstanceOf(
      HttpSchemaMismatchError,
    );
  });
});
