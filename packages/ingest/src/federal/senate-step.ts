/**
 * The seam where M1-05's Senate roll calls join `ingest federal --only votes` (and the votes step of
 * a full run). M1-04 defines the contract and a stub; M1-08 wires M1-05's `runSenateVotesStep`:
 *
 *   const senateVotesStep: SenateVotesStep = async ({ database, http, dependencies, options }) => ({
 *     reports: await runSenateVotesStep(
 *       createSenateVotesDependencies({ db: database, http, federal: dependencies, dryRun: options.dryRun }),
 *       options,
 *     ),
 *   });
 */
import type { Database } from '@just-us/db';
import type { HttpClient } from '@just-us/shared';
import type { FederalIngestOptions } from './federal-options.js';
import type { FederalDependencies, StepReport } from './steps/step-runner.js';

/**
 * What the Senate step receives. It runs after the House votes step, in the same process, under the
 * same advisory lock (none in a dry run), with the same HTTP client (one per process: M1-03 §4 rule 1).
 */
export interface FederalVotesContext {
  /** The database the federal steps use; the Senate reader/writer are built on it. */
  readonly database: Database;
  /** The process's single HTTP client (senate.gov and unitedstates.github.io have host policies). */
  readonly http: HttpClient;
  /**
   * The federal dependencies: `reader.legislatorIdsByBioguide`, `writer.ensureCongressSession`, and
   * `runs` (database or dry-run, so a dry run writes no `ingest_runs` row), `clock`, `logger`.
   */
  readonly dependencies: FederalDependencies;
  /** `congress`, `explicitSince` and `dryRun` apply to the Senate step too. */
  readonly options: FederalIngestOptions;
}

/**
 * What the Senate step returns: one `StepReport` per `ingest_runs` row it wrote (the crosswalk and
 * each session), which `runFederalIngest` folds into the exit code like its own (a failed report →
 * 1, item failures → 3). No reports means zero counts.
 */
export interface StepOutcome {
  readonly reports: readonly StepReport[];
}

/** The Senate votes step. It must not throw for expected failures: those are failed reports. */
export type SenateVotesStep = (context: FederalVotesContext) => Promise<StepOutcome>;

/** Logged by the stub until M1-08 wires the real step. */
export const SENATE_VOTES_NOT_WIRED_MESSAGE = 'senate votes step not wired (M1-08)';

/** The zero-count outcome. */
export const EMPTY_STEP_OUTCOME: StepOutcome = Object.freeze({ reports: [] });

/** The default Senate step: logs that it is not wired and reports nothing. */
export const notWiredSenateVotesStep: SenateVotesStep = (context) => {
  context.dependencies.logger.warn(
    { congress: context.options.congress },
    SENATE_VOTES_NOT_WIRED_MESSAGE,
  );
  return Promise.resolve(EMPTY_STEP_OUTCOME);
};
