import type { IngestRunCounts, LoadOutcomeCounts, UpsertOutcome } from '@just-us/db';
import type { HttpResponseMeta, Logger } from '@just-us/shared';
import { serializeError } from '@just-us/shared';
import { contentSha256 } from '../../common/content-hash.js';
import { describeErrorForRun, NoTrackedMembersError } from '../../common/errors.js';
import {
  failureKindOf,
  optionalRunCounts,
  RECORDED_FAILURE_KINDS,
} from '../../common/failure-kinds.js';
import { sourceInvariantEvent } from '../../common/operational-events.js';
import {
  assertSourceAvailable,
  type ProcessedItem,
  processItem,
} from '../../common/process-item.js';
import { throwIfRunLockLost } from '../../common/run-lock-signal.js';
import { TRACKED_STATE_CODE } from '../../common/tracked-state.js';
import {
  foldWatermark,
  resolveSince,
  WATERMARK_OVERLAP_MS,
  type WatermarkHold,
} from '../../common/watermark.js';
import { type CongressSession, isLatestSession } from '../calendar.js';
import { easternCalendarDate, easternStartOfDay } from '../eastern-time.js';
import { partitionAndLogHolds, type StepReport } from '../steps/step-runner.js';
import type { UnresolvedVoter } from './map-roll-call-vote.js';
import { mapRollCallVote } from './map-roll-call-vote.js';
import { mapVoteMenu, voteMenuKey } from './map-vote-menu.js';
import {
  findMenuLoss,
  isTrustedMenu,
  MAX_VANISHED_VOTES_PER_FULL_PASS,
  MENU_LOSS_OVERRIDES,
  type MenuLossRefusal,
} from './menu-loss-guard.js';
import { menuRefusalEvent } from './menu-refusal-event.js';
import {
  type KnownSenateVote,
  type PlannedVoteFetch,
  planVoteFetches,
  type VoteFetchMode,
  type VoteFetchPlan,
} from './plan-vote-fetches.js';
import { rollCallVoteUrl, senateVoteSourceId } from './senate-gov-urls.js';
import type { SenateVotesDependencies } from './senate-votes-dependencies.js';
import type { SenateVoteScope } from './senate-votes-reader.js';
import { senateInvariantError } from './senate-xml-invariants.js';

/** ingest_runs.source of every Senate session run. */
export const SENATE_VOTES_SOURCE = 'senate_gov' as const;
/** Days between automatic full passes of the latest session (weekly digest cadence). */
export const REFRESH_INTERVAL_DAYS = 7;
const MS_PER_DAY = 86_400_000;

/** NoTrackedMembersError's hint when no legislator has a 'lis' identifier. */
export const SENATE_NO_LIS_IDENTIFIER_HINT =
  "no legislator has an LIS identifier, so Senate votes cannot resolve Indiana's senators: run `just ingest federal --only members` first";

/** The warn line of a refused menu (P5). */
export const MENU_REFUSED_LOG_MESSAGE = 'Senate menu refused; continuing without marking';

/** 'senate:votes:119-2' (schema.md ingest_runs.scope). */
export function senateVotesScope(congress: number, session: CongressSession): string {
  return `senate:votes:${congress}-${session}`;
}

/**
 * ingest_runs.counts of a session run. Vote-level: fetched (details fetched), inserted / updated /
 * unchanged (unchanged includes votes skipped by an equal content_sha256), failed (failed votes,
 * plus one for a refused menu), skipped (known votes not re-fetched + secret-session entries +
 * details not published yet). Soft deletes: restored (votes and positions restored), removed (votes
 * a full-pass menu no longer lists, plus positions marked removed). Senate extras: unresolved
 * (Indiana voters with no 'lis' match, summed over loaded votes), billsCreated (partial bills
 * inserted), relinked (positions whose legislator_id the relink step changed). M1-08 S2:
 * failedByKind and holdsExpired, present only when non-zero.
 */
export interface SenateVotesRunCounts extends IngestRunCounts {
  readonly fetched: number;
  readonly inserted: number;
  readonly updated: number;
  readonly unchanged: number;
  readonly restored: number;
  readonly removed: number;
  readonly skipped: number;
  readonly failed: number;
  readonly unresolved: number;
  readonly billsCreated: number;
  readonly relinked: number;
  readonly failedByKind?: Readonly<Record<string, number>>;
  readonly holdsExpired?: number;
  /** M1-12. ISO instant of the oldest expired hold; present exactly with holdsExpired. */
  readonly holdsExpiredOldestAt?: string;
  /** M1-12 §12. The expired holds by vote source id, for QA's record. */
  readonly expiredHolds?: readonly { readonly key: string; readonly at: string }[];
  /** M1-12 §12. On any run but a full pass: the source ids of the votes it loaded. */
  readonly retriedKeys?: readonly string[];
}

/** Options of one session run. */
export interface SenateVotesSessionOptions {
  readonly congress: number;
  readonly session: CongressSession;
  /**
   * Explicit `--since`: the lower bound of the re-fetch window. Default: last watermark − 1 day. An
   * explicit since also fetches the menu unconditionally ({@link menuIfModifiedSince}).
   */
  readonly since?: Date | undefined;
  /** Force a full pass (every menu vote re-fetched and hash-compared). */
  readonly refresh?: boolean | undefined;
  /**
   * Most stored live votes one full pass may mark removed before its menu is refused as truncated
   * (default MAX_VANISHED_VOTES_PER_FULL_PASS; `--max-vanished`). A non-negative integer.
   */
  readonly maxVanishedVotesPerFullPass?: number | undefined;
  /** `--allow-stale-menu`: accept a menu older than the last trusted one for this run. */
  readonly allowStaleMenu?: boolean | undefined;
}

/** Why a vote was not loaded although it was planned. */
export const SENATE_VOTE_SKIP_REASONS = ['not-published'] as const;

/** What one planned vote came to. */
export type SenateVoteItemOutcome =
  | {
      readonly kind: 'loaded';
      readonly outcome: UpsertOutcome;
      readonly billsCreated: number;
      readonly unresolved: readonly UnresolvedVoter[];
      readonly positions: LoadOutcomeCounts;
    }
  | { readonly kind: 'skipped'; readonly reason: (typeof SENATE_VOTE_SKIP_REASONS)[number] };

/** A planned vote and its result. */
export interface SenateVoteItem {
  readonly planned: PlannedVoteFetch;
  readonly result: ProcessedItem<SenateVoteItemOutcome>;
}

const NO_POSITION_CHANGES: LoadOutcomeCounts = {
  inserted: 0,
  updated: 0,
  unchanged: 0,
  restored: 0,
  removed: 0,
};

/** Every count zero: a session whose menu does not exist yet. */
export const ZERO_SENATE_VOTES_COUNTS: SenateVotesRunCounts = {
  fetched: 0,
  inserted: 0,
  updated: 0,
  unchanged: 0,
  restored: 0,
  removed: 0,
  skipped: 0,
  failed: 0,
  unresolved: 0,
  billsCreated: 0,
  relinked: 0,
};

/**
 * Pure: folds item results, plan numbers and the full pass's removals into ingest_runs.counts. A
 * refused menu counts as one more failed item of kind 'menu-lost-votes' (P5); failed votes are
 * counted per kind; expired holds come from the caller.
 */
export function tallySenateVoteCounts(input: {
  readonly items: readonly SenateVoteItem[];
  readonly fetched: number;
  readonly plan: Pick<VoteFetchPlan, 'skippedKnown' | 'unavailable'> | null;
  /** Votes this run marked removed: a full pass whose menu no longer lists them. */
  readonly removedVotes: number;
  readonly relinked: number;
  readonly menuRefused?: boolean | undefined;
  readonly holdsExpired?: number | undefined;
  readonly holdsExpiredOldestAt?: Date | null | undefined;
  readonly expiredHolds?: readonly WatermarkHold[] | undefined;
  /** M1-12 §12. True on an accepted full pass (no retriedKeys); otherwise the loaded votes are listed. */
  readonly fullPass?: boolean | undefined;
}): SenateVotesRunCounts {
  const results = input.items.map((item) => item.result);
  const failureKinds = [
    ...results.flatMap((result) => (result.kind === 'failed' ? [failureKindOf(result.error)] : [])),
    ...(input.menuRefused === true ? [RECORDED_FAILURE_KINDS.menuLostVotes] : []),
  ];
  const loaded = results.flatMap((result) => (result.kind === 'loaded' ? [result] : []));
  const voteOutcomes = (outcome: UpsertOutcome): number =>
    loaded.filter((result) => result.outcome === outcome).length;
  const positionTotal = (key: keyof LoadOutcomeCounts): number =>
    loaded.reduce((total, result) => total + result.positions[key], 0);
  return {
    fetched: input.fetched,
    inserted: voteOutcomes('inserted'),
    updated: voteOutcomes('updated'),
    unchanged: voteOutcomes('unchanged'),
    restored: voteOutcomes('restored') + positionTotal('restored'),
    removed: input.removedVotes + positionTotal('removed'),
    skipped:
      (input.plan?.skippedKnown ?? 0) +
      (input.plan?.unavailable.length ?? 0) +
      results.filter((result) => result.kind === 'skipped').length,
    failed: failureKinds.length,
    unresolved: loaded.reduce((total, result) => total + result.unresolved.length, 0),
    billsCreated: loaded.reduce((total, result) => total + result.billsCreated, 0),
    relinked: input.relinked,
    ...optionalRunCounts({
      failureKinds,
      holdsExpired: input.holdsExpired,
      holdsExpiredOldestAt: input.holdsExpiredOldestAt,
      expiredHolds: input.expiredHolds,
      retriedKeys:
        input.fullPass === false
          ? input.items.flatMap((item) => (item.result.kind === 'loaded' ? [item.result.key] : []))
          : undefined,
    }),
  };
}

/**
 * Eastern midnight of every vote that failed or is not published yet, keyed by the vote's source id:
 * the watermark is held there so the next run's window (hold − 1 day) and its If-Modified-Since
 * re-cover the vote, for at most the 7-day cap (P1). After the cap, a vote never stored is retried by
 * any run that gets the menu: the latest session's weekly full pass, a changed menu, or an explicit
 * `--since` in any session (which fetches the menu unconditionally).
 */
export function watermarkHolds(items: readonly SenateVoteItem[]): readonly WatermarkHold[] {
  return items
    .filter((item) => item.result.kind === 'failed' || item.result.kind === 'skipped')
    .map((item) => ({ key: item.result.key, at: easternStartOfDay(item.planned.votedOn) }));
}

/**
 * Full pass when forced (`refresh`), on the first run of the scope, or — for the latest session of
 * the Congress only — when the last full pass is REFRESH_INTERVAL_DAYS old or there was none.
 */
export function shouldRunFullPass(input: {
  readonly refresh: boolean;
  readonly previousWatermark: Date | null;
  readonly lastFullPass: Date | null;
  readonly isLatestSession: boolean;
  readonly now: Date;
}): boolean {
  if (input.refresh || input.previousWatermark === null) {
    return true;
  }
  if (!input.isLatestSession) {
    return false;
  }
  return (
    input.lastFullPass === null ||
    input.now.getTime() - input.lastFullPass.getTime() >= REFRESH_INTERVAL_DAYS * MS_PER_DAY
  );
}

/**
 * Pure. The If-Modified-Since of the session's menu request; null sends none (unconditional). A full
 * pass and an explicit `--since` fetch the menu unconditionally: a vote that was never stored (its
 * fetch failed and its hold expired, P1) is planned only as "new" (menu minus known), and a 304
 * carries no menu, so a conditional request would hide that vote until the menu next changes, which
 * in a closed session (no weekly full pass) may be never. A routine incremental run sends the last
 * watermark.
 */
export function menuIfModifiedSince(input: {
  readonly mode: VoteFetchMode;
  readonly explicitSince: Date | undefined;
  readonly previousWatermark: Date | null;
}): Date | null {
  if (input.mode.kind === 'full-pass' || input.explicitSince !== undefined) {
    return null;
  }
  return input.previousWatermark;
}

/** The menu's Last-Modified header only (the guard's comparison and source_modified_at); null when absent or unparsable. */
export function menuLastModified(meta: HttpResponseMeta): Date | null {
  const header = meta.headers['last-modified'];
  const instant = header === undefined ? Number.NaN : Date.parse(header);
  return Number.isFinite(instant) ? new Date(instant) : null;
}

/** The menu's Last-Modified (server clock), else its Date header; [] when neither parses (the watermark's input). */
export function menuServerTimestamps(meta: HttpResponseMeta): readonly Date[] {
  for (const header of [meta.headers['last-modified'], meta.headers.date]) {
    const instant = header === undefined ? Number.NaN : Date.parse(header);
    if (Number.isFinite(instant)) {
      return [new Date(instant)];
    }
  }
  return [];
}

function logUnresolvedVoters(logger: Logger, items: readonly SenateVoteItem[]): void {
  const byVoter = new Map<string, { readonly memberFull: string; readonly votes: number }>();
  for (const item of items) {
    if (item.result.kind !== 'loaded') {
      continue;
    }
    for (const voter of item.result.unresolved) {
      const current = byVoter.get(voter.lisMemberId);
      byVoter.set(voter.lisMemberId, {
        memberFull: voter.memberFull,
        votes: (current?.votes ?? 0) + 1,
      });
    }
  }
  if (byVoter.size > 0) {
    logger.warn(
      {
        unresolvedVoters: [...byVoter].map(([lisMemberId, voter]) => ({ lisMemberId, ...voter })),
      },
      'Indiana senators with no LIS identifier match; their positions are stored with legislator_id null',
    );
  }
}

/** The flag that overrides a refusal for one run, for the log line (null: no override exists). */
function overrideFor(refusal: MenuLossRefusal): string | null {
  return MENU_LOSS_OVERRIDES[refusal.reason];
}

/**
 * One session run (M1-05 §4.2 with M1-08 P1/P5), scope `senate:votes:{congress}-{session}`, source
 * senate_gov: choose full pass vs incremental, fetch the menu (conditional only on an incremental run
 * without an explicit `--since`; see {@link menuIfModifiedSince}), plan,
 * check the menu with `findMenuLoss` (empty, stale against the last TRUSTED menu's Last-Modified, or
 * more than `maxVanishedVotesPerFullPass` vanished), load each planned vote in its own transaction
 * (hash-equal votes are not rewritten), on an accepted full pass mark removed the stored votes the
 * menu no longer lists (never deleted; a later menu that lists one restores it in place), relink
 * positions, then write counts, the watermark and the menu's Last-Modified (`source_modified_at`).
 *
 * A refused menu no longer fails the run (P5): the run falls back to a non-marking incremental plan
 * over the menu it fetched (new numbers plus the since window), records the refusal as one failed
 * item of kind 'menu-lost-votes' (exit 3), and finishes `succeeded` with a non-null `since`, so it is
 * not a full pass and the next run attempts the full pass again. An empty or stale menu advances
 * neither the watermark nor the stored Last-Modified; a menu refused only for too many vanished votes
 * is genuine and newer, so its timestamps count. Failed or unpublished votes hold the watermark at
 * their Eastern date for at most 7 days (P1): older holds are logged and counted `holdsExpired`.
 *
 * A menu that does not exist yet (redirect) for a scope with no stored live votes (a session before
 * its first vote) is a succeeded run with zero counts that marks nothing; for a scope that has stored
 * votes it is a failure (invariant 'menu-unavailable'). Any failure outside one vote (menu
 * unreadable, 'menu-unavailable', NoTrackedMembersError, the transport breaker, a database error)
 * finishes the row `failed` with the counts so far and no watermark, and returns a failed report; it
 * throws only when the ingest_runs row itself cannot be written (or an operational-event sink throws,
 * which is a bug). A refusal emits 'menu-lost-votes' (warning) and a 'menu-unavailable' failure emits
 * a critical event, after its row is written, through `deps.operationalEvents` (M1-12 AC8).
 */
export async function runSenateVotesSession(
  deps: SenateVotesDependencies,
  options: SenateVotesSessionOptions,
): Promise<StepReport<SenateVotesRunCounts>> {
  const { congress, session } = options;
  const scope = senateVotesScope(congress, session);
  const logger = deps.logger.child({ scope });
  const now = new Date(deps.clock.now());

  await deps.runs.abandonStaleRuns(SENATE_VOTES_SOURCE, { scope });
  const sessionId = await deps.federalWriter.ensureCongressSession(congress);
  // Known votes, removals and the relink all cover exactly this scope.
  const voteScope: SenateVoteScope = { sessionId, congressSession: session };
  const previous = await deps.runs.lastSuccessfulWatermark(SENATE_VOTES_SOURCE, scope);
  const lastFullPass = await deps.runs.lastSuccessfulFullPass(SENATE_VOTES_SOURCE, scope);
  const previousMenuLastModified = await deps.runs.lastSuccessfulSourceModifiedAt(
    SENATE_VOTES_SOURCE,
    scope,
  );
  const fullPass = shouldRunFullPass({
    refresh: options.refresh ?? false,
    previousWatermark: previous,
    lastFullPass,
    isLatestSession: isLatestSession(congress, session, now),
    now,
  });
  const since = fullPass
    ? undefined
    : resolveSince({ explicitSince: options.since, lastSuccessfulWatermark: previous });
  const mode: VoteFetchMode =
    since === undefined
      ? { kind: 'full-pass' }
      : { kind: 'incremental', sinceDate: easternCalendarDate(since) };
  const runId = await deps.runs.start({ source: SENATE_VOTES_SOURCE, scope, since });
  logger.info({ mode, since }, 'Senate votes session run started');

  const items: SenateVoteItem[] = [];
  let fetched = 0;
  let plan: VoteFetchPlan | null = null;
  let refusal: MenuLossRefusal | null = null;
  let effectiveSince = since;
  let removedVoteSourceIds: readonly string[] = [];
  const report = (
    status: 'succeeded' | 'failed',
    counts: SenateVotesRunCounts,
    watermark: Date | null,
    error: unknown,
  ): StepReport<SenateVotesRunCounts> => ({
    scope,
    status,
    since: effectiveSince,
    counts,
    watermark,
    error: status === 'failed' ? serializeError(error) : null,
  });

  try {
    const lisLegislatorIds = await deps.reader.loadLisLegislatorIds();
    if (lisLegislatorIds.size === 0) {
      throw new NoTrackedMembersError(congress, SENATE_NO_LIS_IDENTIFIER_HINT);
    }
    // Read before the menu: whether the scope has stored votes decides what a missing menu means.
    const known: ReadonlyMap<number, KnownSenateVote> =
      await deps.reader.findKnownSenateVotes(voteScope);
    const menuOutcome = await deps.senateGov.getVoteMenu(
      congress,
      session,
      menuIfModifiedSince({ mode, explicitSince: options.since, previousWatermark: previous }),
    );
    if (menuOutcome.kind === 'not-found') {
      if (known.size > 0) {
        // A session that has votes cannot lose its menu: fail (watermark held, no full pass
        // recorded) so the next run retries, instead of passing for an empty session.
        const redirect = menuOutcome.location === null ? '' : ` to ${menuOutcome.location}`;
        throw senateInvariantError({
          entity: 'senate-vote-menu',
          key: voteMenuKey(congress, session),
          invariant: 'menu-unavailable',
          detail: `the menu is not found (HTTP ${menuOutcome.meta.status}${redirect}), yet the scope has ${known.size} stored live votes`,
          context: {
            reason: menuOutcome.reason,
            location: menuOutcome.location,
            storedLiveVotes: known.size,
          },
        });
      }
      logger.info({ location: menuOutcome.location }, 'The session has no vote menu yet');
      // M1-16: never a succeeded row once the lock is lost (the catch finishes it failed).
      throwIfRunLockLost(deps.lockLost);
      await deps.runs.finish(runId, {
        status: 'succeeded',
        counts: ZERO_SENATE_VOTES_COUNTS,
        watermark: previous,
        error: null,
      });
      return report('succeeded', ZERO_SENATE_VOTES_COUNTS, previous, null);
    }
    const menu =
      menuOutcome.kind === 'fetched'
        ? mapVoteMenu(menuOutcome.document, { congress, session })
        : null;
    const lastModified = menuOutcome.kind === 'fetched' ? menuLastModified(menuOutcome.meta) : null;
    let fetchPlan = planVoteFetches(menu, known, mode);
    if (menu !== null) {
      // Before any detail is fetched and anything marked.
      refusal = findMenuLoss({
        key: voteMenuKey(congress, session),
        menu,
        storedLiveVotes: known.size,
        vanishedVoteNumbers: fetchPlan.knownMissingFromMenu,
        menuLastModified: lastModified,
        previousMenuLastModified,
        maxVanishedVotes: options.maxVanishedVotesPerFullPass ?? MAX_VANISHED_VOTES_PER_FULL_PASS,
        allowStaleMenu: options.allowStaleMenu ?? false,
      });
    }
    if (refusal !== null && menu !== null) {
      // P5: keep new votes flowing without marking anything. The window is the run's own, else the
      // default from the last watermark, else (a scope's first run) the last day.
      const fallbackSince =
        since ??
        resolveSince({ explicitSince: options.since, lastSuccessfulWatermark: previous }) ??
        new Date(now.getTime() - WATERMARK_OVERLAP_MS);
      effectiveSince = fallbackSince;
      logger.warn(
        {
          reason: refusal.reason,
          ...refusal.context,
          override: overrideFor(refusal),
          fallbackSince: fallbackSince.toISOString(),
        },
        MENU_REFUSED_LOG_MESSAGE,
      );
      deps.operationalEvents.emit(
        menuRefusalEvent({
          scope,
          menuKey: voteMenuKey(congress, session),
          refusal,
          fallbackSince,
        }),
      );
      fetchPlan = planVoteFetches(menu, known, {
        kind: 'incremental',
        sinceDate: easternCalendarDate(fallbackSince),
      });
    }
    plan = fetchPlan;
    // A fetched menu that is not empty or stale may advance the watermark and the stored Last-Modified.
    const trusted = menuOutcome.kind === 'fetched' && isTrustedMenu(refusal);
    const seen = trusted ? menuServerTimestamps(menuOutcome.meta) : [];
    if (plan.unavailable.length > 0) {
      logger.info(
        { voteNumbers: plan.unavailable },
        'Menu entries without data (secret session) are not fetched',
      );
    }

    for (const planned of plan.fetches) {
      const key = senateVoteSourceId(congress, session, planned.voteNumber);
      const result = await processItem<SenateVoteItemOutcome>({
        key,
        logger,
        lockLost: deps.lockLost,
        run: async () => {
          const outcome = await deps.senateGov.getRollCallVote(
            congress,
            session,
            planned.voteNumber,
          );
          if (outcome.kind === 'not-found') {
            logger.info(
              { key, location: outcome.location },
              'Roll call listed but not published yet',
            );
            return { kind: 'skipped', reason: 'not-published' };
          }
          fetched += 1;
          const stored = known.get(planned.voteNumber);
          if (stored?.contentSha256 === contentSha256(outcome.document)) {
            return {
              kind: 'loaded',
              outcome: 'unchanged',
              billsCreated: 0,
              unresolved: [],
              positions: NO_POSITION_CHANGES,
            };
          }
          const record = mapRollCallVote(outcome.document, {
            congress,
            session,
            voteNumber: planned.voteNumber,
            sourceUrl: rollCallVoteUrl(congress, session, planned.voteNumber).href,
            legislatorIdByLisId: lisLegislatorIds,
            trackedStateCode: TRACKED_STATE_CODE,
          });
          if (!record.outcomeRecognized) {
            logger.warn(
              { key, result: record.vote.result },
              'Unknown vote_result phrase; passed left null',
            );
          }
          const loaded = await deps.writer.loadVote(record, sessionId, stored);
          return {
            kind: 'loaded',
            outcome: loaded.outcome,
            billsCreated: loaded.billsCreated,
            unresolved: record.positionResolution.unresolved,
            positions: loaded.positions,
          };
        },
      });
      items.push({ planned, result });
      assertSourceAvailable(items.map((item) => item.result));
    }
    // M1-16: a lock lost after the last roll call stops before the vanish sweep, the relink and a
    // succeeded row (the catch below finishes it failed with INGEST_RUN_LOCK_LOST).
    throwIfRunLockLost(deps.lockLost);

    // After the loads, so a run the transport breaker stops marks nothing; before the relink,
    // so the relink covers the final live set. A refused menu's fallback plan never marks.
    if (plan.keepVoteNumbers !== null) {
      const toSourceId = (voteNumber: number): string =>
        senateVoteSourceId(congress, session, voteNumber);
      removedVoteSourceIds = await deps.writer.markVanishedVotes({
        scope: voteScope,
        keepSourceIds: plan.keepVoteNumbers.map(toSourceId),
        expectedSourceIds: plan.knownMissingFromMenu.map(toSourceId),
      });
      if (removedVoteSourceIds.length > 0) {
        logger.warn(
          { sourceIds: removedVoteSourceIds },
          'Stored votes missing from the menu were marked removed',
        );
      }
    }

    throwIfRunLockLost(deps.lockLost);
    const relinked = await deps.writer.relinkPositions(voteScope);
    throwIfRunLockLost(deps.lockLost);
    const holds = partitionAndLogHolds(watermarkHolds(items), { now, scope, logger });
    const counts = tallySenateVoteCounts({
      items,
      fetched,
      plan,
      removedVotes: removedVoteSourceIds.length,
      relinked,
      menuRefused: refusal !== null,
      holdsExpired: holds.expired,
      holdsExpiredOldestAt: holds.oldestExpiredAt,
      expiredHolds: holds.expiredHolds,
      // The row's since is null exactly for an accepted full pass (a refusal falls back to a window).
      fullPass: refusal === null && mode.kind === 'full-pass',
    });
    const watermark = foldWatermark({ previous, seen, holds: holds.active });
    logUnresolvedVoters(logger, items);
    await deps.runs.finish(runId, {
      status: 'succeeded',
      counts,
      watermark,
      error: null,
      since: refusal === null ? undefined : effectiveSince,
      sourceModifiedAt: trusted ? lastModified : null,
    });
    logger.info({ counts, watermark }, 'Senate votes session run finished');
    return report('succeeded', counts, watermark, null);
  } catch (error) {
    const counts = tallySenateVoteCounts({
      items,
      fetched,
      plan,
      removedVotes: removedVoteSourceIds.length,
      relinked: 0,
      menuRefused: refusal !== null,
    });
    logger.error({ err: error, counts }, 'Senate votes session run failed');
    await deps.runs.finish(runId, {
      status: 'failed',
      counts,
      watermark: null,
      error: describeErrorForRun(error),
      since: refusal === null ? undefined : effectiveSince,
    });
    // After the row is written, so a (buggy) throwing sink cannot leave it `running`.
    const event = sourceInvariantEvent(error, scope);
    if (event !== null) {
      deps.operationalEvents.emit(event);
    }
    return report('failed', counts, null, error);
  }
}
