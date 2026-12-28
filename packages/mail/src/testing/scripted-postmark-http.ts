/** Our real HTTP client over scripted replies: what leaves is recorded, nothing touches the network. */
import {
  createHttpClient,
  createSecret,
  type HttpClient,
  instantClock,
  type Logger,
} from '@just-us/shared';
import { createPostmarkApi, type PostmarkApi } from '../postmark/postmark-api.js';

export const TEST_SERVER_TOKEN = 'test-server-token-not-real';

export type ScriptedReply =
  | { readonly status: number; readonly body?: unknown }
  | { readonly throws: unknown };

export interface RecordedRequest {
  readonly method: string;
  readonly url: URL;
  readonly headers: Headers;
  readonly body: unknown;
}

export interface ScriptedPostmark {
  readonly http: HttpClient;
  readonly api: PostmarkApi;
  readonly requests: readonly RecordedRequest[];
}

function toResponse(reply: ScriptedReply): Response {
  if ('throws' in reply) {
    throw reply.throws;
  }
  const { status, body } = reply;
  return new Response(
    body === undefined ? '' : typeof body === 'string' ? body : JSON.stringify(body),
    { status, headers: { 'content-type': 'application/json' } },
  );
}

/** `replies` in order; a request beyond them fails the test. */
export function scriptPostmark(
  replies: readonly ScriptedReply[],
  logger?: Logger,
): ScriptedPostmark {
  const requests: RecordedRequest[] = [];
  const http = createHttpClient({
    clock: instantClock(Date.parse('2026-12-28T12:00:00Z')),
    random: () => 0,
    ...(logger === undefined ? {} : { logger }),
    fetch: async (url, init) => {
      const reply = replies[requests.length];
      requests.push({
        method: init.method ?? 'GET',
        url,
        headers: new Headers(init.headers),
        body: typeof init.body === 'string' ? JSON.parse(init.body) : null,
      });
      if (reply === undefined) {
        throw new Error(`no reply scripted for request ${requests.length}`);
      }
      return toResponse(reply);
    },
  });
  return {
    http,
    requests,
    api: createPostmarkApi({
      http,
      serverToken: createSecret('POSTMARK_SERVER_TOKEN', TEST_SERVER_TOKEN),
      streamIds: { transactional: 'outbound', broadcast: 'digests' },
    }),
  };
}
