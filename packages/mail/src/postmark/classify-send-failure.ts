/** Pure: how a POST /email that brought no receipt failed, and whether the mail may have left. */
import {
  assertNever,
  type HttpAttemptOutcome,
  HttpHostPausedError,
  type HttpMiss,
  HttpRetryExhaustedError,
  HttpSchemaMismatchError,
  HttpStatusError,
} from '@just-us/shared';
import type { SendFailure } from '../sender/sender.js';

/** What the HTTP client can report instead of a parsed 200. */
export type PostmarkSendProblem =
  | { readonly kind: 'rejected'; readonly status: number; readonly errorCode: number }
  | { readonly kind: 'miss'; readonly miss: HttpMiss }
  | { readonly kind: 'error'; readonly error: PostmarkSendError };

export type PostmarkSendError =
  | HttpHostPausedError
  | HttpRetryExhaustedError
  | HttpSchemaMismatchError
  | HttpStatusError;

/** True for the client errors classifySendFailure knows. Anything else is a bug and must escape. */
export function isPostmarkSendError(error: unknown): error is PostmarkSendError {
  return (
    error instanceof HttpHostPausedError ||
    error instanceof HttpRetryExhaustedError ||
    error instanceof HttpSchemaMismatchError ||
    error instanceof HttpStatusError
  );
}

const UNPROCESSABLE_STATUS = 422;
const THROTTLED_STATUS = 429;
const MAINTENANCE_STATUS = 503;
const FIRST_SERVER_ERROR_STATUS = 500;
/** Postmark: "inactive recipient". */
const INACTIVE_RECIPIENT_CODE = 406;
/** Postmark: send validation, for example an invalid address. */
const INVALID_MESSAGE_CODE = 300;
/** The connection was never made, so nothing was sent. */
const NEVER_CONNECTED_CODES: ReadonlySet<string> = new Set([
  'ECONNREFUSED',
  'ENOTFOUND',
  'EAI_AGAIN',
  'UND_ERR_CONNECT_TIMEOUT',
]);

function classifyRefusedStatus(status: number, errorCode: number | null): SendFailure {
  if (status >= FIRST_SERVER_ERROR_STATUS) {
    return { kind: 'ambiguous', reason: 'server-error' };
  }
  if (status === UNPROCESSABLE_STATUS && errorCode === INACTIVE_RECIPIENT_CODE) {
    return { kind: 'recipient-suppressed' };
  }
  if (status === UNPROCESSABLE_STATUS && errorCode === INVALID_MESSAGE_CODE) {
    return { kind: 'message-rejected', providerCode: errorCode };
  }
  // An unknown code is an account problem on purpose: read as a recipient problem, it could mark every
  // subscriber's digest failed in one run.
  return { kind: 'account-problem', providerCode: errorCode };
}

function classifyLastAttempt(outcome: HttpAttemptOutcome | undefined): SendFailure {
  if (outcome === undefined) {
    return { kind: 'ambiguous', reason: 'connection-lost' };
  }
  switch (outcome.kind) {
    case 'timeout':
      return { kind: 'ambiguous', reason: 'timeout' };
    case 'network':
      return outcome.errorCode !== null && NEVER_CONNECTED_CODES.has(outcome.errorCode)
        ? { kind: 'not-accepted', reason: 'unreachable' }
        : { kind: 'ambiguous', reason: 'connection-lost' };
    case 'status':
      if (outcome.status === THROTTLED_STATUS) {
        return { kind: 'not-accepted', reason: 'throttled' };
      }
      return outcome.status === MAINTENANCE_STATUS
        ? { kind: 'not-accepted', reason: 'maintenance' }
        : { kind: 'ambiguous', reason: 'server-error' };
    default:
      return assertNever(outcome, 'Unhandled HTTP attempt outcome');
  }
}

/** The table of M4-02 §3.3. When in doubt it answers `ambiguous`: a missed digest beats a double one. */
export function classifySendFailure(problem: PostmarkSendProblem): SendFailure {
  switch (problem.kind) {
    case 'rejected':
      return classifyRefusedStatus(problem.status, problem.errorCode);
    case 'miss':
      // unexpected-content is a 200 that is not JSON. A 3xx, 404 or 410 means the URL is wrong for every message.
      return problem.miss.kind === 'unexpected-content'
        ? { kind: 'ambiguous', reason: 'unreadable-reply' }
        : { kind: 'account-problem', providerCode: null };
    case 'error': {
      const { error } = problem;
      if (error instanceof HttpHostPausedError) {
        return { kind: 'not-accepted', reason: 'paused' };
      }
      if (error instanceof HttpSchemaMismatchError) {
        return { kind: 'ambiguous', reason: 'unreadable-reply' };
      }
      if (error instanceof HttpStatusError) {
        return classifyRefusedStatus(error.status, null);
      }
      return classifyLastAttempt(error.attempts.at(-1)?.outcome);
    }
    default:
      return assertNever(problem, 'Unhandled send problem');
  }
}
