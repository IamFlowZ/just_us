/**
 * Step plumbing shared by the federal steps (and M1-05's Senate step): the dependencies, per-item
 * failure isolation with the transport breaker, and one `ingest_runs` row per step.
 */
import type { SourceSystem } from '@just-us/db';
import { type Clock, type Logger, type SerializedError, serializeError } from '@just-us/shared';
import {
  classifyItemError,
  describeErrorForRun,
  SourceUnavailableError,
} from '../../common/errors.js';
import type { IngestRunStore } from '../../common/ingest-run-store.js';
import {
  CONSECUTIVE_TRANSPORT_FAILURES_BEFORE_ABORT,
  type FederalRunCounts,
  type ItemResult,
  type ItemTag,
  tallyCounts,
  trailingTransportFailures,
} from '../../common/item-results.js';
import { foldWatermark } from '../../common/watermark.js';
import type { CongressGovClient } from '../congress-gov/congress-gov-client.js';
import { FEDERAL_SOURCE } from '../federal-options.js';
import type { HouseClerkClient } from '../house-clerk/house-clerk-client.js';
import type { FederalReader } from '../store/federal-reader.js';
import type { FederalWriter } from '../store/federal-writer.js';
import type { LoadResult } from '../store/load-result.js';

/** Only this state's legislators, sponsorships and positions are stored. */
export const TRACKED_STATE_CODE = 'IN' as const;

/** One step's result, as logged and folded into the exit code. */
export interface StepReport {
  readonly scope: string;
  readonly status: 'succeeded' | 'failed';
  readonly since: Date | undefined;
  readonly counts: FederalRunCounts;
  readonly watermark: Date | null;
  readonly error: SerializedError | null;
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
  };
}

/**
 * Runs one unit of work. A throw classified `item` or `transport` becomes a failed result (logged at
 * error, never swallowed); `fatal` is rethrown. When the transport failures at the end of
 * `previous` plus this one reach the breaker threshold, `SourceUnavailableError` is thrown.
 */
export async function processItem(input: {
  readonly key: string;
  readonly previous: readonly ItemResult[];
  readonly holdWatermarkAt: Date | null;
  readonly logger: Logger;
  readonly run: () => Promise<ItemOutcome>;
}): Promise<ItemResult> {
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
    input.logger.error({ key: input.key, transport, err: error }, 'ingest item failed');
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
 * `runs.start` → `execute` → tally + fold → `runs.finish`, then one info line. A throw from `execute`
 * (or a `stepError`) yields a failed report with `error = ${code}: ${message}`; `runStep` itself
 * throws only when `ingest_runs` cannot be written.
 */
export async function runStep(
  deps: Pick<FederalDependencies, 'runs' | 'logger'> & {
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
  const failed = execution.stepError !== undefined;
  const counts = tallyCounts(execution.results, {
    fetched: execution.fetched,
    deactivated: execution.deactivated,
  });
  const holds = execution.results.flatMap((result) =>
    result.kind === 'failed' && result.holdWatermarkAt !== null ? [result.holdWatermarkAt] : [],
  );
  const watermark = failed
    ? null
    : foldWatermark({ previous: definition.previousWatermark, seen: execution.seen, holds });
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
