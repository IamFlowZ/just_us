/**
 * The Senate half of `ingest federal --only votes`: the LIS ↔ bioguide crosswalk, then the session
 * runs. `runSenateVotesForCongress` is what the federal command runs (every begun session, newest
 * first); `runSenateVotesStep` runs one session and stays for the step harness and dev use.
 */
import { throwIfRunLockLost } from '../../common/run-lock-signal.js';
import {
  type CrosswalkRunCounts,
  runLegislatorCrosswalk,
} from '../../crosswalk/legislator-crosswalk.js';
import { type CongressSession, sessionsToIngest } from '../calendar.js';
import type { StepReport } from '../steps/step-runner.js';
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
   * (default MAX_VANISHED_VOTES_PER_FULL_PASS, 5). Raised by an operator accepting a deliberate mass
   * withdrawal (`--max-vanished`). A non-negative integer.
   */
  readonly maxVanishedVotesPerFullPass?: number | undefined;
  /** `--allow-stale-menu`: accept a menu older than the last trusted one for this run. */
  readonly allowStaleMenu?: boolean | undefined;
}

/** What one single-session Senate step invocation did. */
export interface SenateVotesOutcome {
  /** The identifier crosswalk (scope 'federal:identifiers'), run first. */
  readonly crosswalk: StepReport<CrosswalkRunCounts>;
  /** The session run (scope 'senate:votes:{congress}-{session}'). */
  readonly votes: StepReport<SenateVotesRunCounts>;
}

/** Options of {@link runSenateVotesForCongress}. */
export interface SenateCongressOptions {
  readonly congress: number;
  /** Explicit `--since`; undefined → each scope's last watermark − 1 day. */
  readonly since?: Date | undefined;
  /** `--max-vanished`. */
  readonly maxVanishedVotesPerFullPass?: number | undefined;
  /** `--allow-stale-menu`. */
  readonly allowStaleMenu?: boolean | undefined;
  /**
   * `--refresh`: every session runs as a full pass (runSenateVotesSession's `refresh`), closed
   * sessions included. Each session row is then written with `since` null.
   */
  readonly refresh?: boolean | undefined;
}

/** What the Senate step did for one Congress. */
export interface SenateCongressOutcome {
  /** 'federal:identifiers', run once. */
  readonly crosswalk: StepReport<CrosswalkRunCounts>;
  /** One per begun session, newest first: 119-2, then 119-1. */
  readonly sessions: readonly StepReport<SenateVotesRunCounts>[];
}

function assertCommonOptions(
  name: string,
  options: {
    readonly congress: number;
    readonly since?: Date | undefined;
    readonly maxVanishedVotesPerFullPass?: number | undefined;
  },
): void {
  if (!Number.isInteger(options.congress) || options.congress < 1) {
    throw new RangeError(`${name}: congress must be a positive integer, got ${options.congress}`);
  }
  if (options.since !== undefined && Number.isNaN(options.since.getTime())) {
    throw new RangeError(`${name}: since is an invalid Date`);
  }
  const maxVanishedVotes = options.maxVanishedVotesPerFullPass;
  if (
    maxVanishedVotes !== undefined &&
    (!Number.isSafeInteger(maxVanishedVotes) || maxVanishedVotes < 0)
  ) {
    throw new RangeError(
      `${name}: maxVanishedVotesPerFullPass must be a non-negative integer, got ${maxVanishedVotes}`,
    );
  }
}

function assertStepOptions(options: SenateVotesStepOptions): void {
  assertCommonOptions('runSenateVotesStep', options);
  if (options.session !== 1 && options.session !== 2) {
    throw new RangeError(
      `runSenateVotesStep: session must be 1 or 2, got ${String(options.session)}`,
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
 * The crosswalk once, then `runSenateVotesSession` for every session of
 * `sessionsToIngest(congress, now)`, newest first (the session that matters for digests is done
 * before the closed one). A crosswalk failure does not stop the sessions: they resolve against the
 * identifiers already stored, and the relink makes the result independent of order. The caller holds
 * the federal advisory lock (each run's own abandonment of stale rows is safe under it). Never throws
 * for source or item failures: every report carries `status` and `error`.
 * @throws RangeError for invalid options.
 */
export async function runSenateVotesForCongress(
  deps: SenateVotesDependencies,
  options: SenateCongressOptions,
): Promise<SenateCongressOutcome> {
  assertCommonOptions('runSenateVotesForCongress', options);
  const crosswalk = await runLegislatorCrosswalk(deps);
  const newestFirst = sessionsToIngest(options.congress, new Date(deps.clock.now())).toReversed();
  const sessions: StepReport<SenateVotesRunCounts>[] = [];
  for (const session of newestFirst) {
    // M1-16: a session that failed on a lost run lock must not be followed by another one.
    throwIfRunLockLost(deps.lockLost);
    sessions.push(
      await runSenateVotesSession(deps, {
        congress: options.congress,
        session,
        since: options.since,
        maxVanishedVotesPerFullPass: options.maxVanishedVotesPerFullPass,
        allowStaleMenu: options.allowStaleMenu,
        refresh: options.refresh,
      }),
    );
  }
  return { crosswalk, sessions };
}

/**
 * The Senate step for ONE congress/session (the step harness and dev use; `ingest federal` runs
 * {@link runSenateVotesForCongress} through the seam adapter).
 *
 * 1. The identifier crosswalk (cvc_member_data.xml + legislators-current.json →
 *    legislator_identifiers for legislators that already exist). A failure there does not stop
 *    the session run, which uses the identifiers already stored.
 * 2. The session run (see `runSenateVotesSession`).
 *
 * Ordering: run after M1-04's members step (it creates the legislators the crosswalk links). With
 * no 'lis' identifier stored the session run fails with NoTrackedMembersError and requests no
 * vote. The caller holds the ingest advisory lock. Never throws for source or item failures.
 *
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
      allowStaleMenu: options.allowStaleMenu,
    },
  );
}
