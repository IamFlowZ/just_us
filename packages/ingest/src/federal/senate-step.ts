/**
 * The seam where M1-05's Senate roll calls join `ingest federal --only votes` (and the votes step of
 * a full run). M1-04 defined the contract; M1-08 wired the production step in
 * `senate/senate-votes-federal-step.ts`:
 *
 *   export const senateVotesStep: SenateVotesStep = async ({ database, http, dependencies, options }) => {
 *     const deps = createSenateVotesDependencies(
 *       { db: database, http, logger: dependencies.logger, clock: dependencies.clock },
 *       { dryRun: options.dryRun },
 *     );
 *     const outcome = await runSenateVotesForCongress(deps, { congress: options.congress, … });
 *     return { reports: [outcome.crosswalk, ...outcome.sessions].map(toFederalStepReport) };
 *   };
 *
 * `commands/federal.ts` uses it by default; tests that want no Senate traffic inject
 * `noSenateVotesStep` from `testing/federal-harness.ts`.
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
  /** The federal dependencies: the Senate step borrows `clock` and `logger`. */
  readonly dependencies: FederalDependencies;
  /** `congress`, `explicitSince`, `dryRun`, `maxVanishedVotes` and `allowStaleMenu` apply to the Senate step. */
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

/** The zero-count outcome. */
export const EMPTY_STEP_OUTCOME: StepOutcome = Object.freeze({ reports: [] });
