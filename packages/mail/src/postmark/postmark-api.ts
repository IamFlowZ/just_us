/** The only file that knows Postmark's URLs and its token header. */
import {
  createSecret,
  err,
  type HttpClient,
  type HttpPostResult,
  HttpSchemaMismatchError,
  KNOWN_HOSTS,
  ok,
  type RequestOptions,
  type Result,
  type Secret,
} from '@just-us/shared';
import type { ZodType } from 'zod';
import type { EmailAddress } from '../email-address.js';
import { MailProviderContractError, SuppressionNotLiftedError } from '../errors.js';
import type { PostmarkStreamIds } from '../mail-settings.js';
import type { MessageStream } from '../sender/sender.js';
import { isPostmarkSendError, type PostmarkSendProblem } from './classify-send-failure.js';
import {
  type PostmarkEmailRequest,
  type PostmarkErrorBody,
  postmarkErrorSchema,
  postmarkMessageSearchSchema,
  postmarkSendResponseSchema,
  postmarkServerSchema,
  postmarkSuppressionDeleteSchema,
  postmarkSuppressionDumpSchema,
  SUPPRESSION_DELETED_STATUS,
  type SuppressionReason,
} from './postmark-schemas.js';

/** What POST /email came to: the receipt's two fields, or how it failed. */
export type PostmarkSendOutcome = Result<
  { readonly messageId: string; readonly submittedAt: Date },
  PostmarkSendProblem
>;

/** One entry of a stream's suppression list. The raw address is parsed by the reader. */
export interface PostmarkSuppression {
  readonly rawEmail: Secret<'suppressed address'>;
  readonly reason: SuppressionReason;
  readonly createdAt: Date;
}

export interface PostmarkApi {
  /** This server's stream ids, for the request builder. */
  readonly streamIds: PostmarkStreamIds;
  readonly sendEmail: (request: PostmarkEmailRequest) => Promise<PostmarkSendOutcome>;
  readonly readServerTracking: () => Promise<{
    readonly trackOpens: boolean;
    readonly trackLinks: string;
  }>;
  readonly listSuppressions: (stream: MessageStream) => Promise<readonly PostmarkSuppression[]>;
  /**
   * At most 50 a call; the wrapper chunks. Idempotent, so it may retry. Throws SuppressionNotLiftedError,
   * after every chunk was tried, when Postmark kept some.
   */
  readonly deleteSuppressions: (
    stream: MessageStream,
    addresses: readonly EmailAddress[],
  ) => Promise<void>;
  /**
   * The broadcast message carrying `tag`; null only when Postmark answered 200 with a total of zero.
   * Anything else throws. [unverified] path and reply shape (M4-02 §3.5).
   */
  readonly findMessageByTag: (
    tag: string,
  ) => Promise<{ readonly providerMessageId: string } | null>;
}

const POSTMARK_ORIGIN = `https://${KNOWN_HOSTS.postmark}`;
const TOKEN_HEADER = 'X-Postmark-Server-Token';
/** Postmark's limit of addresses per suppression call. */
export const SUPPRESSION_DELETE_CHUNK_SIZE = 50;
/** Deleting a suppression twice is the same as once. */
const IDEMPOTENT_POST_MAX_ATTEMPTS = 4;
/**
 * The message search: unverified until rollout step 5. It is not in the research document, and a search
 * that wrongly finds nothing would call a delivered digest failed; see POSTMARK_SEARCH_VERIFIED. Two
 * results would show that a tag is not unique; the search needs no more.
 */
const MESSAGE_SEARCH = {
  path: '/messages/outbound',
  fixedParameters: { count: '2', offset: '0' },
  tagParameter: 'tag',
  streamParameter: 'messagestream',
} as const;

function chunk<T>(items: readonly T[], size: number): readonly (readonly T[])[] {
  return Array.from({ length: Math.ceil(items.length / size) }, (_, index) =>
    items.slice(index * size, (index + 1) * size),
  );
}

export interface PostmarkApiOptions {
  readonly http: HttpClient;
  readonly serverToken: Secret<'POSTMARK_SERVER_TOKEN'>;
  readonly streamIds: PostmarkStreamIds;
}

export function createPostmarkApi(options: PostmarkApiOptions): PostmarkApi {
  const { http, serverToken, streamIds } = options;
  const withToken = (): RequestOptions => ({ headers: { [TOKEN_HEADER]: serverToken.reveal() } });
  const suppressionsUrl = (stream: MessageStream, action: 'dump' | 'delete'): URL =>
    new URL(
      `/message-streams/${encodeURIComponent(streamIds[stream])}/suppressions/${action}`,
      POSTMARK_ORIGIN,
    );

  /** Misses and unknown shapes become MailProviderContractError; other HTTP errors are log-safe and escape. */
  const readKnownShape = async <T>(
    operation: string,
    request: () => Promise<HttpPostResult<T, PostmarkErrorBody>>,
  ): Promise<T> => {
    let result: HttpPostResult<T, PostmarkErrorBody>;
    try {
      result = await request();
    } catch (error) {
      if (error instanceof HttpSchemaMismatchError) {
        const issues = error.issues.map((issue) => `${issue.path} ${issue.code}`).join('; ');
        throw new MailProviderContractError(operation, issues);
      }
      throw error;
    }
    if (!result.ok) {
      const { error } = result;
      const code = error.kind === 'rejected' ? `, code ${error.body.ErrorCode}` : '';
      throw new MailProviderContractError(
        operation,
        `${error.kind} (HTTP ${error.meta.status}${code})`,
      );
    }
    return result.value.value;
  };

  const getKnownShape = <T>(operation: string, url: URL, schema: ZodType<T>): Promise<T> =>
    readKnownShape(operation, () => http.getJson(url, schema, withToken()));

  return Object.freeze({
    streamIds,

    sendEmail: async (request: PostmarkEmailRequest): Promise<PostmarkSendOutcome> => {
      try {
        const result = await http.postJson(
          new URL('/email', POSTMARK_ORIGIN),
          {
            body: request,
            schema: postmarkSendResponseSchema,
            rejectionSchema: postmarkErrorSchema,
          },
          withToken(),
        );
        if (result.ok) {
          const { MessageID, SubmittedAt } = result.value.value;
          return ok({ messageId: MessageID, submittedAt: new Date(SubmittedAt) });
        }
        const problem = result.error;
        return problem.kind === 'rejected'
          ? err({ kind: 'rejected', status: problem.status, errorCode: problem.body.ErrorCode })
          : err({ kind: 'miss', miss: problem });
      } catch (error) {
        if (isPostmarkSendError(error)) {
          return err({ kind: 'error', error });
        }
        throw error;
      }
    },

    readServerTracking: async () => {
      const server = await getKnownShape(
        'read server settings',
        new URL('/server', POSTMARK_ORIGIN),
        postmarkServerSchema,
      );
      return { trackOpens: server.TrackOpens, trackLinks: server.TrackLinks };
    },

    listSuppressions: async (stream: MessageStream): Promise<readonly PostmarkSuppression[]> => {
      const dump = await getKnownShape(
        'list suppressions',
        suppressionsUrl(stream, 'dump'),
        postmarkSuppressionDumpSchema,
      );
      return dump.Suppressions.map((entry) => ({
        rawEmail: createSecret('suppressed address', entry.EmailAddress),
        reason: entry.SuppressionReason,
        createdAt: new Date(entry.CreatedAt),
      }));
    },

    deleteSuppressions: async (
      stream: MessageStream,
      addresses: readonly EmailAddress[],
    ): Promise<void> => {
      let deletedCount = 0;
      for (const group of chunk(addresses, SUPPRESSION_DELETE_CHUNK_SIZE)) {
        const reply = await readKnownShape('delete suppressions', () =>
          http.postJson(
            suppressionsUrl(stream, 'delete'),
            {
              body: { Suppressions: group.map((email) => ({ EmailAddress: email.reveal() })) },
              schema: postmarkSuppressionDeleteSchema,
              rejectionSchema: postmarkErrorSchema,
            },
            { ...withToken(), maxAttempts: IDEMPOTENT_POST_MAX_ATTEMPTS },
          ),
        );
        deletedCount += reply.Suppressions.filter(
          (entry) => entry.Status === SUPPRESSION_DELETED_STATUS,
        ).length;
      }
      if (deletedCount < addresses.length) {
        throw new SuppressionNotLiftedError(addresses.length - deletedCount);
      }
    },

    findMessageByTag: async (tag: string) => {
      const { path, fixedParameters, tagParameter, streamParameter } = MESSAGE_SEARCH;
      const url = new URL(path, POSTMARK_ORIGIN);
      url.search = new URLSearchParams({
        ...fixedParameters,
        [tagParameter]: tag,
        [streamParameter]: streamIds.broadcast,
      }).toString();
      const { TotalCount: totalCount, Messages: messages } = await getKnownShape(
        'find a message by tag',
        url,
        postmarkMessageSearchSchema,
      );
      const [first] = messages;
      if (first === undefined) {
        if (totalCount > 0) {
          throw new MailProviderContractError(
            'find a message by tag',
            'it counted messages but listed none',
          );
        }
        return null;
      }
      // A filter Postmark ignored would return any message, and we would record the wrong one.
      if (messages.some((message) => message.Tag !== tag)) {
        throw new MailProviderContractError(
          'find a message by tag',
          'it returned a message with another tag',
        );
      }
      return { providerMessageId: first.MessageID };
    },
  });
}
