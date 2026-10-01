import {
  type CrosswalkRunCounts,
  runLegislatorCrosswalk,
} from '../../crosswalk/legislator-crosswalk.js';
import {
  createSenateVotesDependencies,
  type SenateVotesContext,
  type SenateVotesDependencies,
} from './senate-votes-dependencies.js';
import {
  runSenateVotesSession,
  type SenateVotesRunCounts,
  type SenateVotesSessionOptions,
} from './senate-votes-session.js';
import type { SenateStepReport } from './step-report.js';
import type { CongressSession } from './support/calendar.js';

/** Options of {@link runSenateVotesStep}. */
export interface SenateVotesStepOptions {
  /** e.g. 119. */
  readonly congress: number;
  /** 1 | 2. */
  readonly session: CongressSession;
  /** Explicit `--since` (re-fetch window start). Default: the scope's last watermark − 1 day. */
  readonly since?: Date | undefined;
  /** Force a full pass: every menu vote is re-fetched and compared by content_sha256. */
  readonly refresh?: boolean | undefined;
  /** Read and plan everything, write nothing (no identifiers, bills, votes, positions or ingest_runs rows). */
  readonly dryRun?: boolean | undefined;
  /**
   * Most stored live votes one full pass may mark removed before its menu is refused as truncated
   * (default MAX_VANISHED_VOTES_PER_FULL_PASS, 5). Lowered or raised by tests; raised by an operator
   * accepting a deliberate mass withdrawal. A non-negative integer.
   */
  readonly maxVanishedVotesPerFullPass?: number | undefined;
}

/** What one Senate step invocation did. */
export interface SenateVotesOutcome {
  /** The identifier crosswalk (scope 'federal:identifiers'), run first. */
  readonly crosswalk: SenateStepReport<CrosswalkRunCounts>;
  /** The session run (scope 'senate:votes:{congress}-{session}'). */
  readonly votes: SenateStepReport<SenateVotesRunCounts>;
}

function assertStepOptions(options: SenateVotesStepOptions): void {
  if (!Number.isInteger(options.congress) || options.congress < 1) {
    throw new RangeError(
      `runSenateVotesStep: congress must be a positive integer, got ${options.congress}`,
    );
  }
  if (options.session !== 1 && options.session !== 2) {
    throw new RangeError(
      `runSenateVotesStep: session must be 1 or 2, got ${String(options.session)}`,
    );
  }
  if (options.since !== undefined && Number.isNaN(options.since.getTime())) {
    throw new RangeError('runSenateVotesStep: since is an invalid Date');
  }
  const maxVanishedVotes = options.maxVanishedVotesPerFullPass;
  if (
    maxVanishedVotes !== undefined &&
    (!Number.isSafeInteger(maxVanishedVotes) || maxVanishedVotes < 0)
  ) {
    throw new RangeError(
      `runSenateVotesStep: maxVanishedVotesPerFullPass must be a non-negative integer, got ${maxVanishedVotes}`,
    );
  }
}

/** {@link runSenateVotesStep} over already-built dependencies (tests inject doubles here). */
export async function runSenateVotesWithDependencies(
  deps: SenateVotesDependencies,
  options: SenateVotesSessionOptions,
): Promise<SenateVotesOutcome> {
  const crosswalk = await runLegislatorCrosswalk(deps);
  const votes = await runSenateVotesSession(deps, options);
  return { crosswalk, votes };
}

/**
 * The Senate half of `ingest federal --only votes` for ONE congress/session (M1-08 adapts it to
 * M1-04's votes-step injection point and calls it per session, newest first, after House votes).
 *
 * 1. The identifier crosswalk (cvc_member_data.xml + legislators-current.json →
 *    legislator_identifiers for legislators that already exist). A failure there does not stop
 *    the session run, which uses the identifiers already stored.
 * 2. The session run: the vote menu (If-Modified-Since unless a full pass), new vote numbers, the
 *    `since` window (default: last watermark − 1 day), a weekly automatic full pass of the latest
 *    session (and on `refresh` or a scope's first run) comparing content_sha256, one transaction per
 *    vote (partial bill, vote, Indiana positions), on a full pass the stored votes the menu no
 *    longer lists marked removed (never deleted; restored if a later menu lists them; a menu that
 *    is empty, stale, or would remove more than `maxVanishedVotesPerFullPass` fails the run
 *    instead), a relink of positions to the current 'lis' identifiers, and one ingest_runs row
 *    with counts and the watermark.
 *
 * Ordering: run after M1-04's members step (it creates the legislators the crosswalk links). With
 * no 'lis' identifier stored the session run fails with NoTrackedMembersError and requests no
 * vote. The caller holds the ingest advisory lock (stale `running` rows of these scopes are
 * closed as abandoned). Never throws for source or item failures: both reports carry `status` and
 * `error`, which the caller folds into the exit code (failed report → 1, counts.failed > 0 → 3).
 *
 * @param deps the database, the process's shared HTTP client (hosts www.senate.gov and
 *   unitedstates.github.io are registered in M1-03), a logger, and the clock that stamps runs.
 * @throws RangeError for invalid options (congress, session, since, maxVanishedVotesPerFullPass);
 *   database errors that prevent writing ingest_runs.
 */
export async function runSenateVotesStep(
  deps: SenateVotesContext,
  options: SenateVotesStepOptions,
): Promise<SenateVotesOutcome> {
  assertStepOptions(options);
  return runSenateVotesWithDependencies(
    createSenateVotesDependencies(deps, { dryRun: options.dryRun ?? false }),
    {
      congress: options.congress,
      session: options.session,
      since: options.since,
      refresh: options.refresh,
      maxVanishedVotesPerFullPass: options.maxVanishedVotesPerFullPass,
    },
  );
}
