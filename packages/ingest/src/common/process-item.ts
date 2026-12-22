/**
 * Per-item failure isolation shared by every step that walks a list of items: one unit of work's
 * throw becomes a counted, logged failure unless it would fail every item, and a run of transport
 * failures (the source is down) ends the step through the breaker. The federal steps keep their own
 * runner in `federal/steps/step-runner.ts`; both share the classifier and the breaker arithmetic.
 */
import { type Logger, type SerializedError, serializeError } from '@just-us/shared';
import { classifyItemError, SourceUnavailableError } from './errors.js';
import { throwIfRunLockLost } from './run-lock-signal.js';

/** Consecutive transport failures that end a step with `SourceUnavailableError`. */
export const CONSECUTIVE_TRANSPORT_FAILURES_BEFORE_ABORT = 5;

/** The one log message of a failed item, whichever runner recorded it. */
export const ITEM_FAILED_LOG_MESSAGE = 'ingest item failed';

/** A unit of work that did not complete; counted and logged, never swallowed. */
export interface FailedItem {
  readonly kind: 'failed';
  readonly key: string;
  readonly error: SerializedError;
  /** A transport failure (retries exhausted); consecutive ones trip the breaker. */
  readonly transport: boolean;
  /** The thrown value, kept as the cause of a SourceUnavailableError. */
  readonly cause: unknown;
}

/** An outcome with its key, or a failure. */
export type ProcessedItem<TOutcome extends { readonly kind: string }> =
  | (TOutcome & { readonly key: string })
  | FailedItem;

function isTransportFailure(result: {
  readonly kind: string;
}): result is { readonly kind: 'failed'; readonly key: string; readonly transport: true } {
  return result.kind === 'failed' && 'transport' in result && result.transport === true;
}

/**
 * Length of the run of transport failures at the end of `results`; any other result resets it.
 * Works for the federal `ItemResult` and for {@link ProcessedItem} alike.
 */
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

/**
 * The breaker: throws SourceUnavailableError once the results end in
 * CONSECUTIVE_TRANSPORT_FAILURES_BEFORE_ABORT transport failures (the host is down; stop instead of
 * hammering it for every remaining item). Call it after recording each result, so every failure,
 * the last one included, is counted. The error's cause is the last failure's thrown value.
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
      cause: 'cause' in last ? last.cause : undefined,
    });
  }
}

/**
 * Runs one unit of work. A throw classified 'item' or 'transport' becomes a FailedItem, logged at
 * error as {@link ITEM_FAILED_LOG_MESSAGE} with the serialized error; 'fatal' is rethrown (step
 * failure). The caller records the result and then calls {@link assertSourceAvailable}.
 */
export async function processItem<TOutcome extends { readonly kind: string }>(input: {
  readonly key: string;
  readonly logger: Logger;
  /** M1-16: the run lock's signal; once aborted, its reason is thrown before `run` starts. */
  readonly lockLost?: AbortSignal | undefined;
  readonly run: () => Promise<TOutcome>;
}): Promise<ProcessedItem<TOutcome>> {
  throwIfRunLockLost(input.lockLost);
  try {
    return { ...(await input.run()), key: input.key };
  } catch (error) {
    const errorClass = classifyItemError(error);
    if (errorClass === 'fatal') {
      throw error;
    }
    input.logger.error({ key: input.key, errorClass, err: error }, ITEM_FAILED_LOG_MESSAGE);
    return {
      kind: 'failed',
      key: input.key,
      error: serializeError(error),
      transport: errorClass === 'transport',
      cause: error,
    };
  }
}
