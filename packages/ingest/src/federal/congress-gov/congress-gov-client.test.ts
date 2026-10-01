import { HttpFixtureMissingError, HttpMissError } from '@just-us/shared';
import { describe, expect, it } from 'vitest';
import { SourceDataError } from '../../common/errors.js';
import { createReplayHttpClient, TEST_API_KEY } from '../testing/federal-fixtures.js';
import { API_KEY_HEADER, createCongressGovClient } from './congress-gov-client.js';
import {
  billSubresourceUrl,
  billUrl,
  houseVoteMembersUrl,
  memberUrl,
} from './congress-gov-urls.js';

const HR5103 = { congress: 119, type: 'hr', number: 5103 } as const;

describe('createCongressGovClient', () => {
  it('sends the key only as the X-Api-Key header', async () => {
    const replay = createReplayHttpClient();
    const client = createCongressGovClient({ http: replay.http, apiKey: TEST_API_KEY });
    await client.getMember('B001299');
    expect(replay.requestedUrls).toEqual([memberUrl('B001299').href]);
    expect(replay.requestedUrls[0]).not.toContain(TEST_API_KEY.reveal());
    expect(replay.requestHeaders[0]?.get(API_KEY_HEADER)).toBe(TEST_API_KEY.reveal());
  });

  it('lists the delegation and reports the quota headers', async () => {
    const client = createCongressGovClient({
      http: createReplayHttpClient().http,
      apiKey: TEST_API_KEY,
    });
    expect(client.rateLimitStatus()).toBeNull();
    const members = await client.listStateMembers(119, 'IN');
    expect(members.items).toHaveLength(11);
    expect(members.pages).toBe(1);
    expect(client.rateLimitStatus()).toEqual({ limit: 20_000, remaining: expect.any(Number) });
  });

  it('pages locally and stops exactly at the count (pageSize 2, 4 cosponsors → 2 pages)', async () => {
    const replay = createReplayHttpClient();
    const client = createCongressGovClient({
      http: replay.http,
      apiKey: TEST_API_KEY,
      pageSize: 2,
    });
    const cosponsors = await client.listBillCosponsors(HR5103);
    expect(cosponsors.items).toHaveLength(4);
    expect(cosponsors.pages).toBe(2);
    expect(replay.requestedUrls).toEqual([
      billSubresourceUrl(HR5103, 'cosponsors', { offset: 0, limit: 2 }).href,
      billSubresourceUrl(HR5103, 'cosponsors', { offset: 2, limit: 2 }).href,
    ]);
  });

  it('stops on a short page even when the count is larger (trimmed lists), never following pagination.next', async () => {
    const replay = createReplayHttpClient();
    const client = createCongressGovClient({ http: replay.http, apiKey: TEST_API_KEY });
    const cosponsored = await client.listMemberLegislation('B001299', 'cosponsored');
    expect(cosponsored.items.length).toBeLessThan(250);
    expect(replay.requestedUrls).toHaveLength(1);
    expect(
      replay.requestedUrls.every((href) => !href.includes(' ') && href.endsWith('format=json')),
    ).toBe(true);
  });

  it('pages withdrawn cosponsors too (count excludes them)', async () => {
    const client = createCongressGovClient({
      http: createReplayHttpClient().http,
      apiKey: TEST_API_KEY,
    });
    const cosponsors = await client.listBillCosponsors({ congress: 119, type: 'hr', number: 9535 });
    expect(cosponsors.items).toHaveLength(64);
    expect(
      cosponsors.items.filter((cosponsor) => cosponsor.sponsorshipWithdrawnDate != null),
    ).toHaveLength(4);
  });

  it('throws on a missing bill and returns a miss for missing member votes', async () => {
    const faults = new Map([
      [billUrl(HR5103).href, 404],
      [houseVoteMembersUrl(119, 2, 100).href, 404],
    ]);
    const client = createCongressGovClient({
      http: createReplayHttpClient({ faults }).http,
      apiKey: TEST_API_KEY,
    });
    await expect(client.getBill(HR5103)).rejects.toBeInstanceOf(HttpMissError);
    const votes = await client.getHouseVoteMembers(119, 2, 100);
    expect(votes.ok).toBe(false);
    expect(votes.ok ? undefined : votes.error.kind).toBe('not-found');
  });

  it('parses member votes and house-vote pages', async () => {
    const client = createCongressGovClient({
      http: createReplayHttpClient().http,
      apiKey: TEST_API_KEY,
    });
    const votes = await client.getHouseVoteMembers(119, 2, 100);
    expect(votes.ok && votes.value.value.results).toHaveLength(432);
    const page = await client.getHouseVotePage(119, 2, 0);
    expect(page.value.houseRollCallVotes.map((item) => item.rollCallNumber)).toEqual([
      306, 123, 1, 100,
    ]);
    expect(page.value.pagination.count).toBe(314);
  });

  it('fails loudly on a URL with no fixture (proof that URLs are built locally)', async () => {
    const client = createCongressGovClient({
      http: createReplayHttpClient().http,
      apiKey: TEST_API_KEY,
    });
    await expect(client.getMember('Z999999')).rejects.toBeInstanceOf(HttpFixtureMissingError);
  });

  it('validates the page size', () => {
    const { http } = createReplayHttpClient();
    expect(() => createCongressGovClient({ http, apiKey: TEST_API_KEY, pageSize: 0 })).toThrow(
      RangeError,
    );
    expect(() => createCongressGovClient({ http, apiKey: TEST_API_KEY, pageSize: 251 })).toThrow(
      RangeError,
    );
    expect(SourceDataError).toBeDefined();
  });
});
