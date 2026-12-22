/**
 * Step plumbing shared by the federal steps: the dependencies, per-item failure isolation with the
 * transport breaker, the watermark hold cap, and one `ingest_runs` row per step. `StepReport` is
 * generic, so the Senate and crosswalk reports share the type.
 */
import type { IngestRunCounts, SourceSystem } from '@just-us/db';
import { type Clock, type Logger, type SerializedError, serializeError } from '@just-us/shared';
import {
  classifyItemError,
  describeErrorForRun,
  SourceUnavailableError,
} from '../../common/errors.js';
import type { IngestRunStore } from '../../common/ingest-run-store.js';
import {
  type FederalRunCounts,
  type ItemResult,
  type ItemTag,
  tallyCounts,
} from '../../common/item-results.js';
import {
  CONSECUTIVE_TRANSPORT_FAILURES_BEFORE_ABORT,
  ITEM_FAILED_LOG_MESSAGE,
  trailingTransportFailures,
} from '../../common/process-item.js';
import { throwIfRunLockLost } from '../../common/run-lock-signal.js';
import {
  earliestHoldAt,
  foldWatermark,
  partitionWatermarkHolds,
  type WatermarkHold,
} from '../../common/watermark.js';
import type { CongressGovClient } from '../congress-gov/congress-gov-client.js';
import { FEDERAL_SOURCE } from '../federal-options.js';
import type { HouseClerkClient } from '../house-clerk/house-clerk-client.js';
import type { FederalReader } from '../store/federal-reader.js';
import type { FederalWriter } from '../store/federal-writer.js';
import type { LoadResult } from '../store/load-result.js';

/** The log message of holds that passed the cap (P1). */
export const WATERMARK_HOLD_EXPIRED_LOG_MESSAGE = 'watermark hold expired';

/** One step's result, as logged and folded into the exit code; generic so Senate and crosswalk reports share the type. */
export interface StepReport<
  TCounts extends IngestRunCounts & { readonly failed: number } = FederalRunCounts,
> {
  readonly scope: string;
  readonly status: 'succeeded' | 'failed';
  /** The re-fetch window's lower bound; undefined for a full pass (ingest_runs.since null). */
  readonly since: Date | undefined;
  readonly counts: TCounts;
  readonly watermark: Date | null;
  readonly error: SerializedError | null;
}

/** Holds split at the cap: the active instants, how many expired, and the oldest expired instant. */
export interface PartitionedHolds {
  readonly active: readonly Date[];
  readonly expired: number;
  /** M1-12. The oldest expired hold (QA keeps it on record); null when none expired. */
  readonly oldestExpiredAt: Date | null;
  /** M1-12 §12. The expired holds themselves, by item key. */
  readonly expiredHolds: readonly WatermarkHold[];
}

/** No holds: what a failed step (which writes no watermark) uses. */
export const NO_PARTITIONED_HOLDS: PartitionedHolds = Object.freeze({
  active: [],
  expired: 0,
  oldestExpiredAt: null,
  expiredHolds: [],
});

/**
 * Splits holds by the 7-day cap at `now` (the pure `partitionWatermarkHolds`) and logs the expired
 * ones at warn (`watermark hold expired`, with each key and instant), its one side effect: they no
 * longer pull the watermark back (P1).
 */
export function partitionAndLogHolds(
  holds: readonly WatermarkHold[],
  input: { readonly now: Date; readonly scope: string; readonly logger: Logger },
): PartitionedHolds {
  const { active, expired } = partitionWatermarkHolds(holds, input.now);
  if (expired.length > 0) {
    input.logger.warn(
      {
        scope: input.scope,
        holds: expired.map((hold) => ({ key: hold.key, at: hold.at.toISOString() })),
      },
      WATERMARK_HOLD_EXPIRED_LOG_MESSAGE,
    );
  }
  return {
    active: active.map((hold) => hold.at),
    expired: expired.length,
    oldestExpiredAt: earliestHoldAt(expired),
    expiredHolds: expired,
  };
}

/** Everything a federal step needs; the writer and run store are swapped for a dry run. */
export interface FederalDependencies {
  readonly congressGov: CongressGovClient;
  readonly houseClerk: HouseClerkClient;
  readonly reader: FederalReader;
  readonly writer: FederalWriter;
  readonly runs: IngestRunStore;
  readonly clock: Clock;
  readonly logger: Logger;
  /** Bills hydrated at once in the bills step's refresh and hydration phases. Default 1 (sequential). */
  readonly hydrationConcurrency?: number | undefined;
  /**
   * M1-16: the run lock's signal (set by runFederalIngest under the lock). processItem checks it
   * before every item, so a run that lost its lock fails the running step at its next item.
   */
  readonly lockLost?: AbortSignal | undefined;
}

/** `Omit` over a union keeps only common keys; this one maps over the members. */
export type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;
/** What a unit of work returns: a loaded or skipped result without its key. */
export type ItemOutcome = DistributiveOmit<
  Extract<ItemResult, { readonly kind: 'loaded' | 'skipped' }>,
  'key'
>;

/** A loaded outcome from a loader result. */
export function loadedOutcome(
  load: LoadResult,
  extra: {
    readonly tags?: readonly ItemTag[];
    readonly unresolved?: number;
    readonly deferredSummaries?: number;
    readonly seenUpdate?: Date | null;
    /** M1-12 §12. false: the item was not fetched this run (it never counts as retried). */
    readonly fetched?: false;
    /** M2-18 U2. Source URLs the mapper refused for this item. */
    readonly rejectedUrls?: number;
  } = {},
): ItemOutcome {
  return {
    kind: 'loaded',
    outcome: load.outcome,
    tags: extra.tags ?? [],
    unresolved: extra.unresolved ?? 0,
    deferredSummaries: extra.deferredSummaries ?? 0,
    seenUpdate: extra.seenUpdate ?? null,
    removed: load.removed,
    restored: load.restored,
    ...(extra.fetched === false ? { fetched: false } : {}),
    ...(load.latestActionCorrected === true ? { latestActionCorrected: true } : {}),
    ...(extra.rejectedUrls !== undefined && extra.rejectedUrls > 0
      ? { rejectedUrls: extra.rejectedUrls }
      : {}),
  };
}

/**
 * Runs one unit of work. A throw classified `item` or `transport` becomes a failed result (logged at
 * error, never swallowed); `fatal` is rethrown. When the transport failures at the end of
 * `previous` plus this one reach the breaker threshold, `SourceUnavailableError` is thrown. A lost
 * run lock (`lockLost` aborted, M1-16) throws IngestRunLockLostError before `run` starts, outside the
 * item's isolation, so the step fails.
 */
export async function processItem(input: {
  readonly key: string;
  readonly previous: readonly ItemResult[];
  readonly holdWatermarkAt: Date | null;
  readonly logger: Logger;
  readonly lockLost?: AbortSignal | undefined;
  readonly run: () => Promise<ItemOutcome>;
}): Promise<ItemResult> {
  throwIfRunLockLost(input.lockLost);
  try {
    const outcome = await input.run();
    return { ...outcome, key: input.key };
  } catch (error) {
    const errorClass = classifyItemError(error);
    if (errorClass === 'fatal') {
      throw error;
    }
    const transport = errorClass === 'transport';
    const failed: ItemResult = {
      kind: 'failed',
      key: input.key,
      error: serializeError(error),
      transport,
      holdWatermarkAt: input.holdWatermarkAt,
    };
    input.logger.error({ key: input.key, errorClass, err: error }, ITEM_FAILED_LOG_MESSAGE);
    const consecutiveFailures = trailingTransportFailures([...input.previous, failed]);
    if (consecutiveFailures >= CONSECUTIVE_TRANSPORT_FAILURES_BEFORE_ABORT) {
      throw new SourceUnavailableError({
        consecutiveFailures,
        lastItemKey: input.key,
        cause: error,
      });
    }
    return failed;
  }
}

/**
 * What a step body hands back. `stepError` is a step-level failure after partial progress: counts
 * are kept, the status is failed, and no watermark is written.
 */
export interface StepExecution {
  readonly results: readonly ItemResult[];
  readonly fetched: number;
  /** Feeds foldWatermark; holds come from the failed results' `holdWatermarkAt`. */
  readonly seen: readonly Date[];
  readonly deactivated?: number | undefined;
  readonly stepError?: unknown;
}

/** Quota headers for the step's log line. */
export type QuotaStatus = ReturnType<CongressGovClient['rateLimitStatus']>;

/**
 * `runs.start` → `execute` → tally + fold → `runs.finish`, then one info line. The failed results'
 * holds are partitioned at `clock.now()` (P1): active ones hold the watermark, expired ones are
 * logged and counted as `holdsExpired`; failed items are counted per kind (`failedByKind`). A throw
 * from `execute` (or a `stepError`) yields a failed report with `error = ${code}: ${message}`;
 * `runStep` itself throws only when `ingest_runs` cannot be written.
 */
export async function runStep(
  deps: Pick<FederalDependencies, 'runs' | 'logger' | 'clock' | 'lockLost'> & {
    readonly quota?: (() => QuotaStatus) | undefined;
  },
  definition: {
    readonly source?: SourceSystem | undefined;
    readonly scope: string;
    readonly since: Date | undefined;
    readonly previousWatermark: Date | null;
    readonly execute: () => Promise<StepExecution>;
  },
): Promise<StepReport> {
  const source = definition.source ?? FEDERAL_SOURCE;
  const runId = await deps.runs.start({ source, scope: definition.scope, since: definition.since });
  let execution: StepExecution;
  try {
    execution = await definition.execute();
  } catch (error) {
    execution = { results: [], fetched: 0, seen: [], stepError: error };
  }
  // M1-16: a lock lost after the last item (or during the step's own writes between items) must
  // not finalise a succeeded row or move the watermark; the counts reached are kept.
  if (execution.stepError === undefined && deps.lockLost?.aborted === true) {
    execution = { ...execution, stepError: deps.lockLost.reason };
  }
  const failed = execution.stepError !== undefined;
  // A failed step writes no watermark, so its holds neither hold nor expire.
  const holds = failed
    ? NO_PARTITIONED_HOLDS
    : partitionAndLogHolds(
        execution.results.flatMap((result) =>
          result.kind === 'failed' && result.holdWatermarkAt !== null
            ? [{ key: result.key, at: result.holdWatermarkAt }]
            : [],
        ),
        { now: new Date(deps.clock.now()), scope: definition.scope, logger: deps.logger },
      );
  const counts = tallyCounts(execution.results, {
    fetched: execution.fetched,
    deactivated: execution.deactivated,
    holdsExpired: holds.expired,
    holdsExpiredOldestAt: holds.oldestExpiredAt,
    expiredHolds: holds.expiredHolds,
    // A step without a window is a full pass; any other run records the items it retried (§12).
    fullPass: definition.since === undefined,
  });
  const watermark = failed
    ? null
    : foldWatermark({
        previous: definition.previousWatermark,
        seen: execution.seen,
        holds: holds.active,
      });
  await deps.runs.finish(runId, {
    status: failed ? 'failed' : 'succeeded',
    counts,
    watermark,
    error: failed ? describeErrorForRun(execution.stepError) : null,
  });
  const report: StepReport = {
    scope: definition.scope,
    status: failed ? 'failed' : 'succeeded',
    since: definition.since,
    counts,
    watermark,
    error: failed ? serializeError(execution.stepError) : null,
  };
  const quota = deps.quota?.() ?? null;
  const line = {
    scope: report.scope,
    status: report.status,
    since: report.since?.toISOString() ?? null,
    counts,
    watermark: watermark?.toISOString() ?? null,
    rateLimitRemaining: quota?.remaining ?? null,
  };
  if (failed) {
    deps.logger.error({ ...line, err: execution.stepError }, 'ingest step failed');
  } else {
    deps.logger.info(line, 'ingest step finished');
  }
  return report;
}
