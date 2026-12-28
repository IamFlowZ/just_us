import { describe, expect, it } from 'vitest';
import { MAIL_FROM } from '../mail-settings.js';
import { readPostmarkFixture } from '../testing/read-postmark-fixture.js';
import {
  type ScriptedReply,
  scriptPostmark,
  TEST_SERVER_TOKEN,
} from '../testing/scripted-postmark-http.js';
import {
  type SenderContractScenario,
  senderContractSuite,
} from '../testing/sender-contract-suite.js';
import { buildTestMessage } from '../testing/test-message.js';
import { createPostmarkSender } from './postmark-sender.js';

const ACCEPTED: ScriptedReply = {
  status: 200,
  body: readPostmarkFixture('documentation/send-200'),
};

/** The failed element of the documented batch reply; a single send answers 422 with the same body. */
function inactiveRecipientBody(): unknown {
  const batch = readPostmarkFixture('documentation/batch-200-with-406');
  return Array.isArray(batch) ? batch[1] : undefined;
}

/** Only `accepted` and the 406 body are documentation examples; the other replies are synthetic. */
const REPLIES: Readonly<Record<SenderContractScenario, ScriptedReply>> = {
  accepted: ACCEPTED,
  'recipient-suppressed': { status: 422, body: inactiveRecipientBody() },
  'message-rejected': { status: 422, body: { ErrorCode: 300, Message: 'synthetic' } },
  'account-problem': { status: 401, body: { ErrorCode: 10, Message: 'synthetic' } },
  'not-accepted': { status: 429 },
  ambiguous: { status: 500 },
};

senderContractSuite('PostmarkSender (documentation examples, synthetic statuses)', (scenario) => {
  const { api, requests } = scriptPostmark([REPLIES[scenario]]);
  return { sender: createPostmarkSender(api), attemptCount: () => requests.length };
});

describe('the request Postmark receives', () => {
  it.each([
    ['transactional', 'outbound'],
    ['broadcast', 'digests'],
  ] as const)('%s: tracking is off, on the right stream', async (stream, streamId) => {
    const { api, requests } = scriptPostmark([ACCEPTED]);
    await createPostmarkSender(api).send(buildTestMessage({ stream }));
    expect(requests).toHaveLength(1);
    const [request] = requests;
    expect(request?.method).toBe('POST');
    expect(request?.url.href).toBe('https://api.postmarkapp.com/email');
    expect(request?.headers.get('x-postmark-server-token')).toBe(TEST_SERVER_TOKEN);
    expect(request?.body).toStrictEqual({
      From: MAIL_FROM,
      To: 'resident@example.invalid',
      Subject: 'Test subject',
      TextBody: 'Test text',
      HtmlBody: '<p>Test text</p>',
      Tag: 'contract-test',
      MessageStream: streamId,
      TrackOpens: false,
      TrackLinks: 'None',
      Headers: [],
    });
  });

  it('carries both RFC 8058 headers when there is an unsubscribe URL', async () => {
    const { api, requests } = scriptPostmark([ACCEPTED]);
    await createPostmarkSender(api).send(
      buildTestMessage({
        oneClickUnsubscribeUrl: new URL('https://example.invalid/unsubscribe/t'),
      }),
    );
    expect(requests[0]?.body).toMatchObject({
      Headers: [
        { Name: 'List-Unsubscribe', Value: '<https://example.invalid/unsubscribe/t>' },
        { Name: 'List-Unsubscribe-Post', Value: 'List-Unsubscribe=One-Click' },
      ],
    });
  });

  it('takes the receipt from the reply', async () => {
    const { api } = scriptPostmark([ACCEPTED]);
    expect(await createPostmarkSender(api).send(buildTestMessage())).toEqual({
      ok: true,
      value: {
        providerMessageId: '0a129aee-e1cd-480d-b08d-4f48548ff48d',
        acceptedAt: new Date('2014-02-17T12:25:01.417Z'),
      },
    });
  });
});

describe('sends are never repeated', () => {
  it.each([
    ['synthetic 503', { status: 503 }, { kind: 'not-accepted', reason: 'maintenance' }],
    [
      'a dropped connection',
      { throws: new TypeError('terminated') },
      { kind: 'ambiguous', reason: 'connection-lost' },
    ],
    [
      'a 200 with another ErrorCode',
      { status: 200, body: { ErrorCode: 406, Message: 'synthetic' } },
      { kind: 'ambiguous', reason: 'unreadable-reply' },
    ],
  ])('%s: one request', async (_name, reply, failure) => {
    const { api, requests } = scriptPostmark([reply, ACCEPTED]);
    expect(await createPostmarkSender(api).send(buildTestMessage())).toEqual({
      ok: false,
      error: failure,
    });
    expect(requests).toHaveLength(1);
  });

  it('a bug in the transport escapes instead of becoming a send failure', async () => {
    const { api } = scriptPostmark([{ throws: new RangeError('bug') }]);
    await expect(createPostmarkSender(api).send(buildTestMessage())).rejects.toBeInstanceOf(
      RangeError,
    );
  });
});
