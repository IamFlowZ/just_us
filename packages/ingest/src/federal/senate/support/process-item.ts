// TODO(M1-08): consolidate with common/ (M1-04's processItem, classifyItemError and item results).
import { DuplicateKeyInBatchError } from '@just-us/db';
import {
  HttpAbortedError,
  HttpMissError,
  HttpRetryExhaustedError,
  HttpSchemaMismatchError,
  HttpStatusError,
  type Logger,
  type SerializedError,
  serializeError,
} from '@just-us/shared';
import { SourceDataError, SourceUnavailableError } from './ingest-errors.js';

/** This many transport failures in a row mean the host is down: the step stops. */
export const CONSECUTIVE_TRANSPORT_FAILURES_BEFORE_ABORT = 5;

/** How an item's error is treated. */
export const ITEM_ERROR_CLASSES = ['item', 'transport', 'fatal'] as const;
/** One of {@link ITEM_ERROR_CLASSES}. */
export type ItemErrorClass = (typeof ITEM_ERROR_CLASSES)[number];

/** Authentication statuses: every item would fail the same way, so they stop the step. */
const AUTHENTICATION_STATUSES: ReadonlySet<number> = new Set([401, 403]);
/** SQLSTATE class 23: integrity constraint violations (one item's data, not the database). */
const INTEGRITY_VIOLATION_SQLSTATE_PREFIX = '23';
const SQLSTATE_PATTERN = /^[0-9A-Z]{5}$/;
/** Cause chains are short; this bounds a cyclic one. */
const MAX_CAUSE_DEPTH = 8;

function hasIntegrityViolation(error: unknown, depth = 0): boolean {
  if (!(error instanceof Error) || depth > MAX_CAUSE_DEPTH) {
    return false;
  }
  const code = 'code' in error && typeof error.code === 'string' ? error.code : undefined;
  if (
    code !== undefined &&
    SQLSTATE_PATTERN.test(code) &&
    code.startsWith(INTEGRITY_VIOLATION_SQLSTATE_PREFIX)
  ) {
    return true;
  }
  return hasIntegrityViolation(error.cause, depth + 1);
}

/**
 * - HttpRetryExhaustedError → 'transport' (it feeds the breaker).
 * - HttpStatusError 401/403 and HttpAbortedError → 'fatal'.
 * - Other HttpStatusError, HttpMissError, HttpSchemaMismatchError, SourceDataError,
 *   DuplicateKeyInBatchError, and anything whose cause chain holds a Postgres SQLSTATE 23… → 'item'.
 * - Everything else (TypeError, lost connection, loader argument errors, unknown throws) → 'fatal'.
 */
export function classifyItemError(error: unknown): ItemErrorClass {
  if (error instanceof HttpRetryExhaustedError) {
    return 'transport';
  }
  if (error instanceof HttpAbortedError) {
    return 'fatal';
  }
  if (error instanceof HttpStatusError) {
    return AUTHENTICATION_STATUSES.has(error.status) ? 'fatal' : 'item';
  }
  if (
    error instanceof HttpMissError ||
    error instanceof HttpSchemaMismatchError ||
    error instanceof SourceDataError ||
    error instanceof DuplicateKeyInBatchError ||
    hasIntegrityViolation(error)
  ) {
    return 'item';
  }
  return 'fatal';
}

/** A unit of work that did not complete; counted and logged, never swallowed. */
export interface FailedItem {
  readonly kind: 'failed';
  readonly key: string;
  readonly error: SerializedError;
  readonly transport: boolean;
  /** The thrown value, kept as the cause of a SourceUnavailableError. */
  readonly cause: unknown;
}

/** Anything with a `kind`; failures are `FailedItem`. */
export type ItemResult<TOutcome extends { readonly kind: string }> =
  | (TOutcome & { readonly key: string })
  | FailedItem;

/** Length of the run of transport failures at the end of `results` (a success resets it). */
export function trailingTransportFailures(results: readonly { readonly kind: string }[]): number {
  let count = 0;
  for (const result of results.toReversed()) {
    if (!isTransportFailure(result)) {
      break;
    }
    count += 1;
  }
  return count;
}

function isTransportFailure(result: { readonly kind: string }): result is FailedItem {
  return result.kind === 'failed' && 'transport' in result && result.transport === true;
}

/**
 * The breaker: throws SourceUnavailableError once the results end in
 * CONSECUTIVE_TRANSPORT_FAILURES_BEFORE_ABORT transport failures (the host is down; stop instead of
 * hammering it for every remaining item). Call it after recording each result, so every failure,
 * the last one included, is counted.
 */
export function assertSourceAvailable(results: readonly { readonly kind: string }[]): void {
  const consecutive = trailingTransportFailures(results);
  const last = results.at(-1);
  if (
    consecutive >= CONSECUTIVE_TRANSPORT_FAILURES_BEFORE_ABORT &&
    last !== undefined &&
    isTransportFailure(last)
  ) {
    throw new SourceUnavailableError({
      consecutiveFailures: consecutive,
      lastItemKey: last.key,
      cause: last.cause,
    });
  }
}

/**
 * Runs one unit of work. A throw classified 'item' or 'transport' becomes a FailedItem, logged at
 * error with the serialized error; 'fatal' is rethrown (step failure). The caller records the
 * result and then calls {@link assertSourceAvailable}.
 */
export async function processItem<TOutcome extends { readonly kind: string }>(input: {
  readonly key: string;
  readonly logger: Logger;
  readonly run: () => Promise<TOutcome>;
}): Promise<ItemResult<TOutcome>> {
  try {
    return { ...(await input.run()), key: input.key };
  } catch (error) {
    const errorClass = classifyItemError(error);
    if (errorClass === 'fatal') {
      throw error;
    }
    input.logger.error({ key: input.key, err: error, errorClass }, 'item failed');
    return {
      kind: 'failed',
      key: input.key,
      error: serializeError(error),
      transport: errorClass === 'transport',
      cause: error,
    };
  }
}
