/** The read and suppression endpoints. Every reply here is synthetic or a documentation example. */
import { createLogger, serializeError } from '@just-us/shared';
import { describe, expect, it } from 'vitest';
import { MailProviderContractError, SuppressionNotLiftedError } from '../errors.js';
import { readPostmarkFixture } from '../testing/read-postmark-fixture.js';
import { scriptPostmark, TEST_SERVER_TOKEN } from '../testing/scripted-postmark-http.js';
import { buildTestMessage, testEmailAddress } from '../testing/test-message.js';
import { createPostmarkSender } from './postmark-sender.js';

const ADDRESS = 'resident@example.invalid';
const deleted = (count: number) => ({
  status: 200,
  body: { Suppressions: Array.from({ length: count }, () => ({ Status: 'Deleted' })) },
});

describe('readServerTracking', () => {
  it('reads the two server settings', async () => {
    const { api, requests } = scriptPostmark([
      { status: 200, body: { Name: 'just us', TrackOpens: true, TrackLinks: 'HtmlOnly' } },
    ]);
    expect(await api.readServerTracking()).toEqual({ trackOpens: true, trackLinks: 'HtmlOnly' });
    expect(requests[0]?.url.href).toBe('https://api.postmarkapp.com/server');
    expect(requests[0]?.headers.get('x-postmark-server-token')).toBe(TEST_SERVER_TOKEN);
  });

  it('refuses a reply without them, rather than reading it as off', async () => {
    const { api } = scriptPostmark([{ status: 200, body: { Name: 'just us' } }]);
    await expect(api.readServerTracking()).rejects.toBeInstanceOf(MailProviderContractError);
  });
});

describe('listSuppressions', () => {
  it('reads one stream, with the addresses held as Secrets', async () => {
    const { api, requests } = scriptPostmark([
      { status: 200, body: readPostmarkFixture('synthetic/suppressions-dump') },
    ]);
    const suppressions = await api.listSuppressions('broadcast');
    expect(requests[0]?.url.pathname).toBe('/message-streams/digests/suppressions/dump');
    expect(suppressions.map(({ reason }) => reason)).toEqual([
      'ManualSuppression',
      'HardBounce',
      'SpamComplaint',
    ]);
    expect(suppressions[0]?.createdAt).toEqual(new Date('2026-12-10T13:58:33Z'));
    expect(suppressions[0]?.rawEmail.reveal()).toBe(ADDRESS);
    expect(JSON.stringify(suppressions)).not.toContain(ADDRESS);
  });
});

describe('deleteSuppressions', () => {
  it('sends 50 addresses a call', async () => {
    const { api, requests } = scriptPostmark([deleted(50), deleted(50), deleted(1)]);
    const addresses = Array.from({ length: 101 }, (_, index) =>
      testEmailAddress(`resident${index}@example.invalid`),
    );
    await api.deleteSuppressions('transactional', addresses);
    expect(requests.map(({ url }) => url.pathname)).toEqual(
      Array.from({ length: 3 }, () => '/message-streams/outbound/suppressions/delete'),
    );
    expect(requests[2]?.body).toEqual({
      Suppressions: [{ EmailAddress: 'resident100@example.invalid' }],
    });
  });

  it('retries, because deleting twice is the same as once (synthetic 503)', async () => {
    const { api, requests } = scriptPostmark([{ status: 503 }, deleted(1)]);
    await api.deleteSuppressions('transactional', [testEmailAddress()]);
    expect(requests).toHaveLength(2);
  });

  it('says how many Postmark kept', async () => {
    const { api } = scriptPostmark([
      { status: 200, body: readPostmarkFixture('synthetic/suppressions-delete') },
    ]);
    const error = await api
      .deleteSuppressions('transactional', [testEmailAddress(), testEmailAddress()])
      .catch((reason: unknown) => reason);
    expect(error).toBeInstanceOf(SuppressionNotLiftedError);
    expect(error).toMatchObject({ failedCount: 1 });
  });

  it('names the code of a refusal, never its text', async () => {
    const { api } = scriptPostmark([
      { status: 422, body: { ErrorCode: 402, Message: `bad ${ADDRESS}` } },
    ]);
    const error = await api
      .deleteSuppressions('transactional', [testEmailAddress()])
      .catch((reason: unknown) => reason);
    expect(error).toBeInstanceOf(MailProviderContractError);
    expect(String(error)).toContain('402');
    expect(JSON.stringify(serializeError(error))).not.toContain(ADDRESS);
  });
});

describe('findMessageByTag', () => {
  const TAG = '4a1d2c3b-0000-4000-8000-000000000001';

  it('asks the broadcast stream and returns the message id', async () => {
    const { api, requests } = scriptPostmark([
      { status: 200, body: { TotalCount: 1, Messages: [{ MessageID: 'm-1', Tag: TAG }] } },
    ]);
    expect(await api.findMessageByTag(TAG)).toEqual({ providerMessageId: 'm-1' });
    expect(requests[0]?.url.pathname).toBe('/messages/outbound');
    expect(Object.fromEntries(requests[0]?.url.searchParams ?? [])).toEqual({
      count: '2',
      offset: '0',
      tag: TAG,
      messagestream: 'digests',
    });
  });

  it('returns null when there is none', async () => {
    const { api } = scriptPostmark([{ status: 200, body: { TotalCount: 0, Messages: [] } }]);
    expect(await api.findMessageByTag(TAG)).toBeNull();
  });

  it.each([
    ['counts messages but lists none', { TotalCount: 3, Messages: [] }],
    ['has no total', { Messages: [] }],
  ])('is no evidence of absence when the reply %s', async (_name, body) => {
    const { api } = scriptPostmark([{ status: 200, body }]);
    await expect(api.findMessageByTag(TAG)).rejects.toBeInstanceOf(MailProviderContractError);
  });

  it('refuses a message with another tag: the filter was ignored', async () => {
    const { api } = scriptPostmark([
      { status: 200, body: { TotalCount: 1, Messages: [{ MessageID: 'm-2', Tag: 'other' }] } },
    ]);
    await expect(api.findMessageByTag(TAG)).rejects.toBeInstanceOf(MailProviderContractError);
  });
});

describe('nothing personal is logged', () => {
  it('neither the address nor the token, at trace level, over failures and successes', async () => {
    const lines: string[] = [];
    const logger = createLogger({
      level: 'trace',
      destination: { write: (line: string): void => void lines.push(line) },
    });
    const { api } = scriptPostmark(
      [
        { status: 422, body: { ErrorCode: 406, Message: `inactive: ${ADDRESS}` } },
        { status: 500, body: ADDRESS },
        { status: 503, body: ADDRESS },
        deleted(1),
      ],
      logger,
    );
    const sender = createPostmarkSender(api);
    const results = [
      await sender.send(buildTestMessage()),
      await sender.send(buildTestMessage()),
      await api.deleteSuppressions('transactional', [testEmailAddress()]),
    ];
    expect(lines.length).toBeGreaterThan(0);
    const everything = `${lines.join('\n')}${JSON.stringify(results)}`;
    expect(everything).not.toContain(ADDRESS);
    expect(everything).not.toContain(TEST_SERVER_TOKEN);
  });
});
