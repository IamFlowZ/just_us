/**
 * What the Indiana steps share: injected dependencies (design §3.12) and the run-row helpers that
 * make a dry run write nothing.
 */
import type { DatabaseExecutor, IngestRunCounts } from '@just-us/db';
import type { Clock, HttpClient, Logger } from '@just-us/shared';
import { isJustUsError } from '@just-us/shared';
import type { OpenStatesClient } from '../client/open-states-client.js';
import { OPENSTATES_ERROR_CODES } from '../errors.js';
import {
  finishIngestRun,
  type IngestRunFinish,
  recordIngestRunProgress,
  startIngestRun,
} from '../support/ingest-run-log.js';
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
}

/** The current instant from the injected clock. */
export function nowOf(context: StepContext): Date {
  return new Date(context.dependencies.clock.now());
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
    : await startIngestRun(context.dependencies.db, {
        source: 'openstates',
        scope,
        since,
        startedAt,
      });
  context.dependencies.requestMeter.beginStep(runId, startedAt);
  return runId;
}

/** Records progress counts (no-op in a dry run). */
export async function recordStepProgress(
  context: StepContext,
  runId: string | null,
  counts: IngestRunCounts,
): Promise<void> {
  if (runId !== null) {
    await recordIngestRunProgress(context.dependencies.db, runId, counts);
  }
}

/** Finishes a run row (no-op in a dry run). */
export async function finishStepRun(
  context: StepContext,
  runId: string | null,
  finish: Omit<IngestRunFinish, 'finishedAt'>,
): Promise<void> {
  if (runId !== null) {
    await finishIngestRun(context.dependencies.db, runId, {
      ...finish,
      finishedAt: nowOf(context),
    });
  }
}

/** `${code}: ${message}` for `ingest_runs.error`: log-safe by construction of our errors. */
export function describeRunError(error: unknown): string {
  if (isJustUsError(error)) {
    return `${error.code}: ${error.message}`;
  }
  return error instanceof Error ? `${error.name}: ${error.message}` : String(error);
}

/** 'OPENSTATES_QUOTA_STOP: <kind>; resets at <ISO>'. */
export function describeQuotaStop(stop: IngestStop, budget: DailyBudgetPlan): string {
  return `${OPENSTATES_ERROR_CODES.QUOTA_STOP}: ${describeIngestStop(stop, budget.resetsAt)}`;
}
