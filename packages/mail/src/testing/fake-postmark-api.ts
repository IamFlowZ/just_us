/** Postmark's read and suppression endpoints in memory, for the reconcile's callers. It cannot send. */
import { createSecret } from '@just-us/shared';
import { MailMessageInvalidError, SuppressionNotLiftedError } from '../errors.js';
import type { PostmarkApi } from '../postmark/postmark-api.js';
import type { SuppressionReason } from '../postmark/postmark-schemas.js';
import type { MessageStream } from '../sender/sender.js';

export interface FakeSuppression {
  readonly stream: MessageStream;
  readonly email: string;
  readonly reason: SuppressionReason;
  readonly createdAt: Date;
}

export interface FakePostmarkState {
  readonly trackOpens?: boolean;
  readonly trackLinks?: string;
  readonly suppressions?: readonly FakeSuppression[];
  /** Tag → message id. */
  readonly messagesByTag?: Readonly<Record<string, string>>;
}

export interface FakePostmarkApi extends PostmarkApi {
  readonly remainingSuppressions: () => readonly FakeSuppression[];
  /** The tags looked up, in order. */
  readonly searchedTags: readonly string[];
}

export function createFakePostmarkApi(state: FakePostmarkState = {}): FakePostmarkApi {
  let suppressions = [...(state.suppressions ?? [])];
  const searchedTags: string[] = [];
  return Object.freeze({
    streamIds: { transactional: 'outbound', broadcast: 'broadcast' },
    searchedTags,
    remainingSuppressions: () => suppressions,
    sendEmail: () =>
      Promise.reject(new MailMessageInvalidError('the fake Postmark API never sends')),
    readServerTracking: async () => ({
      trackOpens: state.trackOpens ?? false,
      trackLinks: state.trackLinks ?? 'None',
    }),
    listSuppressions: async (stream: MessageStream) =>
      suppressions
        .filter((entry) => entry.stream === stream)
        .map((entry) => ({
          rawEmail: createSecret('suppressed address', entry.email),
          reason: entry.reason,
          createdAt: entry.createdAt,
        })),
    deleteSuppressions: async (stream, addresses) => {
      const wanted = new Set(addresses.map((email) => email.reveal().toLowerCase()));
      const isDeleted = (entry: FakeSuppression): boolean =>
        entry.stream === stream &&
        entry.reason !== 'SpamComplaint' &&
        wanted.has(entry.email.toLowerCase());
      const deletedCount = suppressions.filter(isDeleted).length;
      suppressions = suppressions.filter((entry) => !isDeleted(entry));
      if (deletedCount < addresses.length) {
        throw new SuppressionNotLiftedError(addresses.length - deletedCount);
      }
    },
    findMessageByTag: async (tag: string) => {
      searchedTags.push(tag);
      const providerMessageId = state.messagesByTag?.[tag];
      return providerMessageId === undefined ? null : { providerMessageId };
    },
  } satisfies FakePostmarkApi);
}
