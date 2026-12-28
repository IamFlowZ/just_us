/**
 * Tester's checks of what leaves for Postmark and what gets logged about it (M4-02 ACs 1 and 3). The
 * HTTP client is the real one over a scripted fetch; replies other than the documentation examples
 * are synthetic statuses.
 */
import { createHttpClient, createLogger, createSecret, instantClock } from '@just-us/shared';
import { describe, expect, it } from 'vitest';
import { MailMessageInvalidError } from '../errors.js';
import { MESSAGE_STREAMS } from '../sender/sender.js';
import { createFakeSender } from '../testing/fake-sender.js';
import { readPostmarkFixture } from '../testing/read-postmark-fixture.js';
import { type ScriptedReply, scriptPostmark } from '../testing/scripted-postmark-http.js';
import { buildTestMessage } from '../testing/test-message.js';
import { createPostmarkApi } from './postmark-api.js';
import { createPostmarkSender } from './postmark-sender.js';

const UNSUBSCRIBE = new URL('https://just-us.fyi/unsubscribe?token=t');
const ACCEPTED: ScriptedReply = {
  status: 200,
  body: readPostmarkFixture('documentation/send-200'),
};

function capture() {
  const lines: string[] = [];
  const logger = createLogger({
    level: 'trace',
    destination: { write: (line: string): void => void lines.push(line) },
  });
  return { logger, lines };
}

describe('every request to Postmark', () => {
  it.each(MESSAGE_STREAMS)('has tracking off on the %s stream, and no headers', async (stream) => {
    const scripted = scriptPostmark([ACCEPTED]);
    await createPostmarkSender(scripted.api).send(buildTestMessage({ stream }));
    expect(scripted.requests[0]?.body).toMatchObject({
      TrackOpens: false,
      TrackLinks: 'None',
      Headers: [],
    });
  });

  it('carries the two List-Unsubscribe headers only when a transactional message asks', async () => {
    const scripted = scriptPostmark([ACCEPTED]);
    await createPostmarkSender(scripted.api).send(
      buildTestMessage({ oneClickUnsubscribeUrl: UNSUBSCRIBE }),
    );
    expect(scripted.requests[0]?.body).toHaveProperty('Headers', [
      { Name: 'List-Unsubscribe', Value: `<${UNSUBSCRIBE.href}>` },
      { Name: 'List-Unsubscribe-Post', Value: 'List-Unsubscribe=One-Click' },
    ]);
  });

  it('is never made for our own unsubscribe headers on broadcast, by either sender', async () => {
    const scripted = scriptPostmark([]);
    const message = buildTestMessage({ stream: 'broadcast', oneClickUnsubscribeUrl: UNSUBSCRIBE });
    for (const sender of [createPostmarkSender(scripted.api), createFakeSender()]) {
      await expect(sender.send(message)).rejects.toBeInstanceOf(MailMessageInvalidError);
    }
    expect(scripted.requests).toEqual([]);
  });
});

describe('the Postmark host', () => {
  /** A fetch that answers `status` and refuses every other host, redirect targets included. */
  function guarded(status: number) {
    const hosts: string[] = [];
    const redirects: unknown[] = [];
    const http = createHttpClient({
      clock: instantClock(0),
      random: () => 0,
      fetch: async (url, init) => {
        hosts.push(url.host);
        redirects.push(init.redirect);
        if (url.protocol !== 'https:' || url.host !== 'api.postmarkapp.com') {
          throw new Error('refused host');
        }
        return new Response(null, { status, headers: { location: 'https://evil.invalid/steal' } });
      },
    });
    const api = createPostmarkApi({
      http,
      serverToken: createSecret('POSTMARK_SERVER_TOKEN', 'not-a-token'),
      streamIds: { transactional: 'outbound', broadcast: '../../../evil.invalid' },
    });
    return { api, hosts, redirects };
  }

  it.each([301, 302, 307, 308])(
    'is the only one asked: a %s elsewhere is not followed, so the token stays',
    async (status) => {
      const { api, hosts, redirects } = guarded(status);
      const result = await createPostmarkSender(api).send(buildTestMessage());
      expect(result.ok).toBe(false);
      for (const call of [
        () => api.readServerTracking(),
        () => api.listSuppressions('broadcast'),
        () => api.findMessageByTag('//evil.invalid'),
        () => api.deleteSuppressions('broadcast', [buildTestMessage().to]),
      ]) {
        await expect(call()).rejects.toThrow();
      }
      expect(new Set(hosts)).toEqual(new Set(['api.postmarkapp.com']));
      expect(new Set(redirects)).toEqual(new Set(['manual']));
    },
  );
});

describe('a failed send', () => {
  const ECHO = { ErrorCode: 406, Message: 'Found inactive addresses: resident@example.invalid.' };
  const networkError = new TypeError('fetch failed', {
    cause: Object.assign(new Error('reset resident@example.invalid'), { code: 'ECONNRESET' }),
  });

  it.each([
    ['406 quoting the address', { status: 422, body: ECHO }, 'recipient-suppressed'],
    ['401 quoting the address', { status: 401, body: ECHO }, 'account-problem'],
    ['429', { status: 429, body: ECHO }, 'not-accepted'],
    ['500', { status: 500, body: ECHO }, 'ambiguous'],
    ['503', { status: 503, body: ECHO }, 'not-accepted'],
    ['200 quoting the address', { status: 200, body: ECHO }, 'ambiguous'],
    ['200 HTML', { status: 200, body: 'resident@example.invalid' }, 'ambiguous'],
    ['a lost connection', { throws: networkError }, 'ambiguous'],
  ] as const)('%s: one attempt, no address in result or log', async (_name, reply, kind) => {
    const { logger, lines } = capture();
    const scripted = scriptPostmark([reply], logger);
    const result = await createPostmarkSender(scripted.api).send(buildTestMessage());
    expect(result).toMatchObject({ ok: false, error: { kind } });
    expect(scripted.requests).toHaveLength(1);
    expect(JSON.stringify(result)).not.toContain('@');
    expect(lines.join('')).not.toContain('@');
  });

  it('a 429 pauses nothing into a silent resend: the next send makes one request', async () => {
    const scripted = scriptPostmark([{ status: 429 }, ACCEPTED]);
    const sender = createPostmarkSender(scripted.api);
    await sender.send(buildTestMessage());
    expect((await sender.send(buildTestMessage())).ok).toBe(true);
    expect(scripted.requests).toHaveLength(2);
  });
});
