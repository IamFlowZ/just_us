/**
 * `ingest federal` orchestration: under the advisory lock (none in a dry run), abandon stale runs,
 * then run the selected steps in order (members → votes → bills); a failed step never stops the
 * next. The exit code: any failed step → 1; else any failed item → 3; else 0.
 */
import type { Database, DatabaseHandle } from '@just-us/db';
import { type HttpClient, serializeError } from '@just-us/shared';
import { withTryAdvisoryLock } from '../common/advisory-lock.js';
import { EMPTY_FEDERAL_RUN_COUNTS } from '../common/item-results.js';
import { throwIfRunLockLost } from '../common/run-lock-signal.js';
import { congressForDate } from './calendar.js';
import {
  FEDERAL_SCOPE_PREFIX,
  FEDERAL_SOURCE,
  FEDERAL_STEP_ORDER,
  type FederalIngestOptions,
} from './federal-options.js';
import type { SenateVotesStep } from './senate-step.js';
import { runBillsStep } from './steps/bills-step.js';
import { runHouseVotesStep } from './steps/house-votes-step.js';
import { runMembersStep } from './steps/members-step.js';
import type { FederalDependencies, StepReport } from './steps/step-runner.js';

/** Process exit codes of `ingest federal`. */
export const EXIT_CODES = {
  ok: 0,
  stepFailed: 1,
  invalidUsage: 2,
  completedWithItemFailures: 3,
} as const;
/** One of {@link EXIT_CODES}. */
export type ExitCode = (typeof EXIT_CODES)[keyof typeof EXIT_CODES];

/** Held for the whole run; distinct from the migration and test-database lock keys. */
export const FEDERAL_INGEST_ADVISORY_LOCK_KEY = 0x4a55_0104;
/** Below this `x-ratelimit-limit` the key is not a registered one (DEMO_KEY allows 10/hour). */
export const MINIMUM_EXPECTED_RATE_LIMIT = 1_000;
/** Scope of the report recorded when the injected Senate step throws instead of reporting. */
export const SENATE_STEP_FAILURE_SCOPE = 'senate:votes';

/** Everything one run needs besides its options. */
export interface FederalIngestEnvironment {
  readonly dependencies: FederalDependencies;
  readonly database: Database;
  readonly pool: DatabaseHandle['pool'];
  readonly http: HttpClient;
  readonly senateVotesStep: SenateVotesStep;
}

/** The run's step reports and exit code. */
export interface FederalIngestReport {
  readonly steps: readonly StepReport[];
  readonly exitCode: ExitCode;
}

/** Any failed step → 1; else any failed item → 3; else 0. */
export function exitCodeFor(reports: readonly StepReport[]): ExitCode {
  if (reports.some((report) => report.status === 'failed')) {
    return EXIT_CODES.stepFailed;
  }
  return reports.some((report) => report.counts.failed > 0)
    ? EXIT_CODES.completedWithItemFailures
    : EXIT_CODES.ok;
}

async function runSenateStep(
  environment: FederalIngestEnvironment,
  options: FederalIngestOptions,
): Promise<readonly StepReport[]> {
  try {
    const outcome = await environment.senateVotesStep({
      database: environment.database,
      http: environment.http,
      dependencies: environment.dependencies,
      options,
    });
    return outcome.reports;
  } catch (error) {
    environment.dependencies.logger.error({ err: error }, 'senate votes step threw');
    return [
      {
        scope: SENATE_STEP_FAILURE_SCOPE,
        status: 'failed',
        since: options.explicitSince,
        counts: EMPTY_FEDERAL_RUN_COUNTS,
        watermark: null,
        error: serializeError(error),
      },
    ];
  }
}

async function runSteps(
  environment: FederalIngestEnvironment,
  options: FederalIngestOptions,
): Promise<FederalIngestReport> {
  const { dependencies } = environment;
  const abandoned = await dependencies.runs.abandonStaleRuns(FEDERAL_SOURCE, {
    scopePrefix: FEDERAL_SCOPE_PREFIX,
  });
  if (abandoned > 0) {
    dependencies.logger.warn(
      { abandoned },
      'marked runs left running by a killed process as failed',
    );
  }
  const current = congressForDate(new Date(dependencies.clock.now()));
  const reports: StepReport[] = [];
  let warnedAboutQuota = false;
  for (const step of options.only === undefined ? FEDERAL_STEP_ORDER : [options.only]) {
    // M1-16: a failed step never stops the next, except a lost run lock: nothing more may write.
    throwIfRunLockLost(dependencies.lockLost);
    switch (step) {
      case 'members':
        if (options.congress !== current) {
          dependencies.logger.info(
            { congress: options.congress },
            'members are listed for the current congress only; skipping',
          );
          break;
        }
        reports.push(await runMembersStep(dependencies, options));
        break;
      case 'votes':
        reports.push(...(await runHouseVotesStep(dependencies, options)));
        throwIfRunLockLost(dependencies.lockLost);
        reports.push(...(await runSenateStep(environment, options)));
        break;
      case 'bills':
        reports.push(await runBillsStep(dependencies, options));
        break;
    }
    const quota = dependencies.congressGov.rateLimitStatus();
    if (
      !warnedAboutQuota &&
      quota?.limit !== null &&
      quota?.limit !== undefined &&
      quota.limit < MINIMUM_EXPECTED_RATE_LIMIT
    ) {
      warnedAboutQuota = true;
      dependencies.logger.warn(
        { limit: quota.limit },
        'x-ratelimit-limit is low: is CONGRESS_API_KEY a registered key?',
      );
    }
  }
  return { steps: reports, exitCode: exitCodeFor(reports) };
}

/**
 * Runs `ingest federal`. A second concurrent (non-dry) run throws `IngestAlreadyRunningError` before
 * writing anything. Under the lock, its lost-connection signal becomes `dependencies.lockLost`
 * (M1-16): the running step fails at its next item with INGEST_RUN_LOCK_LOST, no later step starts,
 * and the run throws IngestRunLockLostError.
 */
export function runFederalIngest(
  environment: FederalIngestEnvironment,
  options: FederalIngestOptions,
): Promise<FederalIngestReport> {
  if (options.dryRun) {
    return runSteps(environment, options);
  }
  return withTryAdvisoryLock(
    environment.pool,
    FEDERAL_INGEST_ADVISORY_LOCK_KEY,
    (lockLost) =>
      runSteps(
        { ...environment, dependencies: { ...environment.dependencies, lockLost } },
        options,
      ),
    { logger: environment.dependencies.logger },
  );
}
