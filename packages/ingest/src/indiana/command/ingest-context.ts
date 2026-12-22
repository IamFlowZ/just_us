/**
 * What the Indiana steps share: injected dependencies (design §3.12) and the run-row helpers that
 * make a dry run write nothing. Run rows go through the common store (M1-08 consolidation).
 */
import type { DatabaseExecutor, IngestRunCounts } from '@just-us/db';
import type { Clock, HttpClient, Logger } from '@just-us/shared';
import {
  createIngestRunStore,
  type IngestRunFinish,
  type IngestRunStore,
} from '../../common/ingest-run-store.js';
import { throwIfRunLockLost } from '../../common/run-lock-signal.js';
import type { OpenStatesClient } from '../client/open-states-client.js';
import { OPENSTATES_ERROR_CODES } from '../errors.js';
import type { DailyBudgetPlan, IngestStop } from './daily-budget.js';
import { describeIngestStop } from './daily-budget.js';
import type { RequestMeter } from './request-meter.js';

/** Everything `runIndianaIngest` needs from the outside world. */
export interface IndianaIngestDependencies {
  readonly db: DatabaseExecutor;
  /** The process's one HttpClient (bulk URL downloads go through it too). */
  readonly http: HttpClient;
  readonly openStates: OpenStatesClient;
  readonly budget: DailyBudgetPlan;
  /** Fed by the HttpClient's daily-budget hook. */
  readonly requestMeter: RequestMeter;
  readonly clock: Pick<Clock, 'now'>;
  readonly logger: Logger;
  readonly readLocalFile: (path: string) => Promise<Uint8Array>;
  /** Default MINIMUM_CURRENT_ROSTER_SIZE; tests inject a small roster threshold. */
  readonly minimumRosterSize?: number | undefined;
}

/** A step's view of the run. */
export interface StepContext {
  readonly dependencies: IndianaIngestDependencies;
  readonly dryRun: boolean;
  /**
   * M1-16: aborts with IngestRunLockLostError when the run lock's connection dies; undefined when no
   * lock is held (a dry run, or the unlocked core in tests).
   */
  readonly lockLost?: AbortSignal | undefined;
}

/** M1-16: stops the step at an item boundary once the run lock is lost (see throwIfRunLockLost). */
export function throwIfStepLockLost(context: StepContext): void {
  throwIfRunLockLost(context.lockLost);
}

/** The current instant from the injected clock. */
export function nowOf(context: StepContext): Date {
  return new Date(context.dependencies.clock.now());
}

/** `ingest_runs.source` of every Indiana step. */
export const INDIANA_RUN_SOURCE = 'openstates' as const;

/** The common run store over the step's database and clock (reads work in a dry run too). */
export function runStoreOf(
  dependencies: Pick<IndianaIngestDependencies, 'db' | 'clock'>,
): IngestRunStore {
  return createIngestRunStore(dependencies.db, dependencies.clock);
}

/** Starts a run row and attributes requests to it; a dry run writes nothing (runId null). */
export async function beginStepRun(
  context: StepContext,
  scope: string,
  since: Date | null,
): Promise<string | null> {
  const startedAt = nowOf(context);
  const runId = context.dryRun
    ? null
    : await runStoreOf(context.dependencies).start({
        source: INDIANA_RUN_SOURCE,
        scope,
        since: since ?? undefined,
      });
  context.dependencies.requestMeter.beginStep(runId, startedAt);
  return runId;
}

/** Records progress counts (no-op in a dry run); keeps the request meter's own count. */
export async function recordStepProgress(
  context: StepContext,
  runId: string | null,
  counts: IngestRunCounts,
): Promise<void> {
  if (runId !== null) {
    await runStoreOf(context.dependencies).recordProgress(runId, counts);
  }
}

/** Finishes a run row (no-op in a dry run); `finished_at` comes from the clock. */
export async function finishStepRun(
  context: StepContext,
  runId: string | null,
  finish: IngestRunFinish,
): Promise<void> {
  if (runId !== null) {
    await runStoreOf(context.dependencies).finish(runId, finish);
  }
}

/** 'OPENSTATES_QUOTA_STOP: <kind>; resets at <ISO>'. */
export function describeQuotaStop(stop: IngestStop, budget: DailyBudgetPlan): string {
  return `${OPENSTATES_ERROR_CODES.QUOTA_STOP}: ${describeIngestStop(stop, budget.resetsAt)}`;
}
