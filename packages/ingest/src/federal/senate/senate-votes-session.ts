import type { IngestRunCounts, LoadOutcomeCounts, UpsertOutcome } from '@just-us/db';
import type { HttpResponseMeta, Logger } from '@just-us/shared';
import { serializeError } from '@just-us/shared';
import type { UnresolvedVoter } from './map-roll-call-vote.js';
import { mapRollCallVote } from './map-roll-call-vote.js';
import { mapVoteMenu, voteMenuKey } from './map-vote-menu.js';
import { assertMenuKeepsStoredVotes, MAX_VANISHED_VOTES_PER_FULL_PASS } from './menu-loss-guard.js';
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
import { formatRunError, type SenateStepReport } from './step-report.js';
import { type CongressSession, isLatestSession } from './support/calendar.js';
import { contentSha256 } from './support/content-hash.js';
import { easternCalendarDate, easternStartOfDay } from './support/eastern-time.js';
import { NoTrackedMembersError } from './support/ingest-errors.js';
import { assertSourceAvailable, type ItemResult, processItem } from './support/process-item.js';
import { TRACKED_STATE_CODE } from './support/tracked-state.js';
import { foldWatermark, resolveSince } from './support/watermark.js';

/** ingest_runs.source of every Senate session run. */
export const SENATE_VOTES_SOURCE = 'senate_gov' as const;
/** Days between automatic full passes of the latest session (weekly digest cadence). */
export const REFRESH_INTERVAL_DAYS = 7;
const MS_PER_DAY = 86_400_000;

/** 'senate:votes:119-2' (schema.md ingest_runs.scope). */
export function senateVotesScope(congress: number, session: CongressSession): string {
  return `senate:votes:${congress}-${session}`;
}

/**
 * ingest_runs.counts of a session run. Vote-level: fetched (details fetched), inserted / updated /
 * unchanged (unchanged includes votes skipped by an equal content_sha256), failed, skipped (known
 * votes not re-fetched + secret-session entries + details not published yet). Soft deletes:
 * restored (votes and positions restored), removed (votes a full-pass menu no longer lists,
 * plus positions marked removed). Senate extras: unresolved (Indiana voters with no 'lis' match,
 * summed over loaded votes), billsCreated (partial bills inserted), relinked (positions whose
 * legislator_id the relink step changed).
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
}

/** Options of one session run. */
export interface SenateVotesSessionOptions {
  readonly congress: number;
  readonly session: CongressSession;
  /** Explicit `--since`: the lower bound of the re-fetch window. Default: last watermark − 1 day. */
  readonly since?: Date | undefined;
  /** Force a full pass (every menu vote re-fetched and hash-compared). */
  readonly refresh?: boolean | undefined;
  /**
   * Most stored live votes one full pass may mark removed before its menu is refused as truncated
   * (default MAX_VANISHED_VOTES_PER_FULL_PASS). A non-negative integer.
   */
  readonly maxVanishedVotesPerFullPass?: number | undefined;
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
  readonly result: ItemResult<SenateVoteItemOutcome>;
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

/** Pure: folds item results, plan numbers and the full pass's removals into ingest_runs.counts. */
export function tallySenateVoteCounts(input: {
  readonly items: readonly SenateVoteItem[];
  readonly fetched: number;
  readonly plan: Pick<VoteFetchPlan, 'skippedKnown' | 'unavailable'> | null;
  /** Votes this run marked removed: a full pass whose menu no longer lists them. */
  readonly removedVotes: number;
  readonly relinked: number;
}): SenateVotesRunCounts {
  const results = input.items.map((item) => item.result);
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
    failed: results.filter((result) => result.kind === 'failed').length,
    unresolved: loaded.reduce((total, result) => total + result.unresolved.length, 0),
    billsCreated: loaded.reduce((total, result) => total + result.billsCreated, 0),
    relinked: input.relinked,
  };
}

/**
 * Eastern midnight of every vote that failed or is not published yet: the watermark is held there
 * so the next run's window (hold − 1 day) and its If-Modified-Since re-cover the vote.
 */
export function watermarkHolds(items: readonly SenateVoteItem[]): readonly Date[] {
  return items
    .filter((item) => item.result.kind === 'failed' || item.result.kind === 'skipped')
    .map((item) => easternStartOfDay(item.planned.votedOn));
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

/** The menu's Last-Modified (server clock), else its Date header; [] when neither parses. */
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

/**
 * One session run (design §4.2), scope `senate:votes:{congress}-{session}`, source senate_gov:
 * choose full pass vs incremental, fetch the menu (conditional unless full pass), plan, refuse a
 * menu that would lose stored votes (assertMenuKeepsStoredVotes: empty, stale, or more than
 * `maxVanishedVotesPerFullPass` vanished), load each planned vote in its own transaction
 * (hash-equal votes are not rewritten), on a full pass mark removed the stored votes the menu no
 * longer lists (never deleted; a later menu that lists one restores it in place; see
 * planVoteFetches for the rule), relink positions, then write counts and the watermark (menu
 * Last-Modified, held back by failed or unpublished votes). A menu that does not exist yet
 * (redirect) for a scope with no stored live votes (a session before its first vote) is a
 * succeeded run with zero counts that marks nothing; for a scope that has stored votes it is a
 * failure (invariant 'menu-unavailable'), never an empty session or the week's full pass.
 *
 * Any failure outside one vote (menu unreadable or refused, invariant, NoTrackedMembersError, the
 * transport breaker, a database error) finishes the row `failed` with the counts so far and no
 * watermark (so the last successful one holds and no full pass is recorded: the next run retries),
 * and returns a failed report; it throws only when the ingest_runs row itself cannot be written.
 */
export async function runSenateVotesSession(
  deps: SenateVotesDependencies,
  options: SenateVotesSessionOptions,
): Promise<SenateStepReport<SenateVotesRunCounts>> {
  const { congress, session } = options;
  const scope = senateVotesScope(congress, session);
  const logger = deps.logger.child({ scope });
  const now = new Date(deps.clock.now());

  await deps.runs.abandonStaleRuns(SENATE_VOTES_SOURCE, scope);
  const sessionId = await deps.federalWriter.ensureCongressSession(congress);
  // Known votes, removals and the relink all cover exactly this scope.
  const voteScope: SenateVoteScope = { sessionId, congressSession: session };
  const previous = await deps.runs.lastSuccessfulWatermark(SENATE_VOTES_SOURCE, scope);
  const lastFullPass = await deps.runs.lastSuccessfulFullPass(SENATE_VOTES_SOURCE, scope);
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
  let removedVoteSourceIds: readonly string[] = [];
  const report = (
    status: 'succeeded' | 'failed',
    counts: SenateVotesRunCounts,
    watermark: Date | null,
    error: unknown,
  ): SenateStepReport<SenateVotesRunCounts> => ({
    scope,
    status,
    since,
    counts,
    watermark,
    error: status === 'failed' ? serializeError(error) : null,
  });

  try {
    const lisLegislatorIds = await deps.reader.loadLisLegislatorIds();
    if (lisLegislatorIds.size === 0) {
      throw new NoTrackedMembersError(congress);
    }
    // Read before the menu: whether the scope has stored votes decides what a missing menu means.
    const known: ReadonlyMap<number, KnownSenateVote> =
      await deps.reader.findKnownSenateVotes(voteScope);
    const menuOutcome = await deps.senateGov.getVoteMenu(
      congress,
      session,
      mode.kind === 'full-pass' ? null : previous,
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
    const seen = menuOutcome.kind === 'fetched' ? menuServerTimestamps(menuOutcome.meta) : [];
    const fetchPlan = planVoteFetches(menu, known, mode);
    if (menu !== null) {
      // Before any detail is fetched and anything marked: a refused menu fails the run with zero
      // counts (the plan is not adopted), so nothing is marked and the next run retries.
      assertMenuKeepsStoredVotes({
        key: voteMenuKey(congress, session),
        menu,
        storedLiveVotes: known.size,
        vanishedVoteNumbers: fetchPlan.knownMissingFromMenu,
        menuLastModified: seen[0] ?? null,
        previousWatermark: previous,
        maxVanishedVotes: options.maxVanishedVotesPerFullPass ?? MAX_VANISHED_VOTES_PER_FULL_PASS,
      });
    }
    plan = fetchPlan;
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

    // After the loads, so a run the transport breaker stops marks nothing; before the relink,
    // so the relink covers the final live set.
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

    const relinked = await deps.writer.relinkPositions(voteScope);
    const counts = tallySenateVoteCounts({
      items,
      fetched,
      plan,
      removedVotes: removedVoteSourceIds.length,
      relinked,
    });
    const watermark = foldWatermark({ previous, seen, holds: watermarkHolds(items) });
    logUnresolvedVoters(logger, items);
    await deps.runs.finish(runId, { status: 'succeeded', counts, watermark, error: null });
    logger.info({ counts, watermark }, 'Senate votes session run finished');
    return report('succeeded', counts, watermark, null);
  } catch (error) {
    const counts = tallySenateVoteCounts({
      items,
      fetched,
      plan,
      removedVotes: removedVoteSourceIds.length,
      relinked: 0,
    });
    logger.error({ err: error, counts }, 'Senate votes session run failed');
    await deps.runs.finish(runId, {
      status: 'failed',
      counts,
      watermark: null,
      error: formatRunError(error),
    });
    return report('failed', counts, null, error);
  }
}
