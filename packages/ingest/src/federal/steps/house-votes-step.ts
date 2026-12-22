/**
 * The House votes step (`federal:votes:{c}-{s}` per session, 117th Congress on): list the session's
 * roll calls, walk them newest-first, fetch `/members` only for new or changed ones, and stop at a
 * known, unchanged vote older than the window. The Clerk XML is the fallback per roll call, and a
 * probe of `roll{N}.xml` when the list itself cannot be read.
 *
 * The recorded list pages (2026-09-27) are unordered, so an unordered list is read in full (≤ 3
 * requests per session) and every item is walked; an ordered list is paged newest-first and stops
 * early.
 */

import {
  err,
  type HttpMiss,
  HttpMissError,
  type HttpResult,
  type HttpSuccess,
  ok,
  type Result,
} from '@just-us/shared';
import { classifyItemError, SourceUnavailableError } from '../../common/errors.js';
import { failureKindOf } from '../../common/failure-kinds.js';
import type { ItemResult, ItemTag } from '../../common/item-results.js';
import { logRejectedUrls } from '../../common/rejected-url.js';
import { throwIfRunLockLost } from '../../common/run-lock-signal.js';
import { TRACKED_STATE_CODE } from '../../common/tracked-state.js';
import { resolveSince } from '../../common/watermark.js';
import { type CongressSession, sessionsToIngest, sessionYear } from '../calendar.js';
import {
  detectRollCallOrder,
  MAX_PAGES_PER_LIST,
  nextPageOffset,
  planNewestFirstOffsets,
} from '../congress-gov/pagination.js';
import type {
  HouseVoteListItem,
  HouseVoteListPage,
  HouseVoteMemberVotes,
} from '../congress-gov/schemas/house-votes.js';
import { FEDERAL_SOURCE, type FederalIngestOptions, houseVotesScope } from '../federal-options.js';
import { clerkRollCallUrl, isHouseClerkUrl } from '../house-clerk/house-clerk-urls.js';
import type { ClerkRollCall } from '../house-clerk/roll-call-schema.js';
import { mapClerkRollCall } from '../mappers/clerk-roll-call-mapper.js';
import { mapHouseVote } from '../mappers/house-vote-mapper.js';
import {
  houseVoteSourceId,
  type MappedVote,
  type VoteMappingContext,
} from '../mappers/vote-common.js';
import type { StoredVote } from '../store/federal-reader.js';
import {
  type FederalDependencies,
  type ItemOutcome,
  loadedOutcome,
  processItem,
  runStep,
  type StepExecution,
  type StepReport,
} from './step-runner.js';

/** The stop rule looks 2 days past `since` (house-vote lags ~1 day; known votes cost no request). */
export const HOUSE_VOTE_LAG_ALLOWANCE_MS = 2 * 86_400_000;
/** List-failure fallback: at most this many sequential `roll{NNN}.xml` probes per run. */
export const CLERK_MAX_PROBES_PER_RUN = 1_000;
/** The only answer that means the probe has passed the newest roll call. */
const CLERK_NO_SUCH_ROLL_CALL_STATUS = 404;

/** Stop walking at a known vote whose stored update equals the listed one and that started before since − allowance. */
export function shouldStopHouseVoteScan(input: {
  readonly knownUnchanged: boolean;
  readonly startDate: Date;
  readonly since: Date | undefined;
}): boolean {
  return (
    input.knownUnchanged &&
    input.since !== undefined &&
    input.startDate.getTime() < input.since.getTime() - HOUSE_VOTE_LAG_ALLOWANCE_MS
  );
}

/** Newest first; one entry per roll number (a roll repeated across pages is walked once). */
export function orderNewestFirst(
  items: readonly HouseVoteListItem[],
): readonly HouseVoteListItem[] {
  const byRoll = new Map(items.map((item) => [item.rollCallNumber, item]));
  return [...byRoll.values()].toSorted((left, right) => right.rollCallNumber - left.rollCallNumber);
}

interface SessionRun {
  readonly deps: FederalDependencies;
  readonly congress: number;
  readonly session: CongressSession;
  readonly since: Date | undefined;
  readonly sessionId: string;
  readonly stored: ReadonlyMap<string, StoredVote>;
  readonly context: VoteMappingContext;
  readonly results: ItemResult[];
  readonly seen: Date[];
}

function withBillCreated(tags: readonly ItemTag[], createdBill: boolean): readonly ItemTag[] {
  return createdBill ? [...tags, 'bill-created'] : tags;
}

async function loadMapped(
  run: SessionRun,
  mapped: MappedVote,
  known: StoredVote | undefined,
  tags: readonly ItemTag[],
  seenUpdate: Date | null,
): Promise<ItemOutcome> {
  logRejectedUrls(run.deps.logger, mapped.vote.sourceId, mapped.rejectedUrls);
  const loaded = await run.deps.writer.loadVote(mapped, known);
  return loadedOutcome(loaded, {
    tags: withBillCreated(tags, loaded.createdBill),
    unresolved: mapped.unresolvedCount,
    seenUpdate,
    rejectedUrls: mapped.rejectedUrls.length,
  });
}

function clerkUrlFor(
  run: SessionRun,
  item: Pick<HouseVoteListItem, 'rollCallNumber' | 'sourceDataURL'>,
): URL {
  if (item.sourceDataURL !== null && item.sourceDataURL !== undefined) {
    const url = new URL(item.sourceDataURL);
    if (isHouseClerkUrl(url)) {
      return url;
    }
  }
  return clerkRollCallUrl(sessionYear(run.congress, run.session), item.rollCallNumber);
}

function mapClerk(
  run: SessionRun,
  rollCall: HttpSuccess<ClerkRollCall>,
  rollCallNumber: number,
  url: URL,
): MappedVote {
  return mapClerkRollCall(rollCall, {
    ...run.context,
    congress: run.congress,
    congressSession: run.session,
    rollCallNumber,
    sourceUrl: url.href,
  });
}

/** `/members` for a listed roll call, else the Clerk XML (a miss or a non-fatal throw falls back). */
async function loadListedVote(
  run: SessionRun,
  item: HouseVoteListItem,
  known: StoredVote | undefined,
): Promise<ItemOutcome> {
  const { deps, congress, session } = run;
  const startDate = new Date(item.startDate);
  let members: HttpResult<HouseVoteMemberVotes> | undefined;
  let membersError: unknown;
  try {
    members = await deps.congressGov.getHouseVoteMembers(congress, session, item.rollCallNumber);
  } catch (error) {
    if (classifyItemError(error) === 'fatal') {
      throw error;
    }
    membersError = error;
  }
  if (members?.ok === true) {
    const mapped = mapHouseVote(members.value, {
      ...run.context,
      requested: { congress, session, rollCallNumber: item.rollCallNumber },
    });
    return loadMapped(run, mapped, known, [], startDate);
  }
  const url = clerkUrlFor(run, item);
  deps.logger.warn(
    {
      key: houseVoteSourceId(congress, session, item.rollCallNumber),
      miss: members?.ok === false ? members.error.kind : undefined,
      err: membersError,
      fallback: url.href,
    },
    'house-vote member votes unavailable; falling back to the House Clerk',
  );
  const clerk = await deps.houseClerk.getRollCall(url);
  if (!clerk.ok) {
    throw new HttpMissError(clerk.error);
  }
  return loadMapped(
    run,
    mapClerk(run, clerk.value, item.rollCallNumber, url),
    known,
    ['fallback'],
    startDate,
  );
}

/** Stored, with the listed update recorded. A Clerk-sourced row records no update, so it never is. */
function isKnownUnchanged(run: SessionRun, item: HouseVoteListItem): boolean {
  const known = run.stored.get(houseVoteSourceId(run.congress, run.session, item.rollCallNumber));
  return (
    known !== undefined &&
    known.sourceUpdatedAt !== null &&
    known.sourceUpdatedAt.getTime() === Date.parse(item.updateDate)
  );
}

/** The stop rule, for an ordered walk only: a known, unchanged vote older than the window. */
function endsOrderedWalk(run: SessionRun, item: HouseVoteListItem): boolean {
  return shouldStopHouseVoteScan({
    knownUnchanged: isKnownUnchanged(run, item),
    startDate: new Date(item.startDate),
    since: run.since,
  });
}

/** Handles one listed roll call: a known, unchanged one costs no request; others are loaded. */
async function walkItem(run: SessionRun, item: HouseVoteListItem): Promise<void> {
  const sourceId = houseVoteSourceId(run.congress, run.session, item.rollCallNumber);
  const startDate = new Date(item.startDate);
  if (isKnownUnchanged(run, item)) {
    run.results.push({
      ...loadedOutcome(
        { outcome: 'unchanged', removed: 0, restored: 0 },
        { seenUpdate: startDate },
      ),
      key: sourceId,
    });
    run.seen.push(startDate);
    return;
  }
  const result = await processItem({
    key: sourceId,
    previous: run.results,
    holdWatermarkAt: startDate,
    logger: run.deps.logger,
    lockLost: run.deps.lockLost,
    run: () => loadListedVote(run, item, run.stored.get(sourceId)),
  });
  run.results.push(result);
  if (result.kind === 'loaded') {
    run.seen.push(startDate);
  }
}

/** The walk's result: items examined, and the list error that cut it short (the Clerk probe's trigger). */
interface SessionWalk {
  readonly examined: number;
  readonly listError?: unknown;
}

/** A list page, or the error reading it (a failed page is the list failure, not an item failure). */
async function fetchPage(
  run: SessionRun,
  offset: number,
): Promise<Result<HttpSuccess<HouseVoteListPage>, unknown>> {
  try {
    return ok(await run.deps.congressGov.getHouseVotePage(run.congress, run.session, offset));
  } catch (error) {
    return err(error);
  }
}

/** Lists and walks the session. */
async function walkSession(run: SessionRun): Promise<SessionWalk> {
  const pageSize = run.deps.congressGov.pageSize;
  const firstPage = await fetchPage(run, 0);
  if (!firstPage.ok) {
    return { examined: 0, listError: firstPage.error };
  }
  const firstItems = firstPage.value.value.houseRollCallVotes;
  const totalCount = firstPage.value.value.pagination.count;
  const order = detectRollCallOrder(firstItems.map((item) => item.rollCallNumber));
  if (order === 'unordered') {
    const items = [...firstItems];
    let offset = nextPageOffset({
      offset: 0,
      limit: pageSize,
      itemsOnPage: firstItems.length,
      totalCount,
    });
    for (let pages = 1; offset !== null && pages < MAX_PAGES_PER_LIST; pages += 1) {
      const page = await fetchPage(run, offset);
      if (!page.ok) {
        return { examined: 0, listError: page.error };
      }
      items.push(...page.value.value.houseRollCallVotes);
      offset = nextPageOffset({
        offset,
        limit: pageSize,
        itemsOnPage: page.value.value.houseRollCallVotes.length,
        totalCount,
      });
    }
    if (offset !== null) {
      run.deps.logger.warn(
        { pages: MAX_PAGES_PER_LIST, totalCount },
        'house-vote list did not end within the page cap',
      );
    }
    // Every page is already paid for and a known, unchanged vote costs no request, so the whole
    // list is walked: the stop rule would only skip corrections to older votes and Clerk-sourced
    // rows waiting to be upgraded. Every buffered item is walked, so `examined` is the walk's length.
    const walk = orderNewestFirst(items);
    for (const item of walk) {
      await walkItem(run, item);
    }
    return { examined: walk.length };
  }
  let examined = 0;
  for (const offset of planNewestFirstOffsets({ order, totalCount, limit: pageSize })) {
    const page = offset === 0 ? firstPage : await fetchPage(run, offset);
    if (!page.ok) {
      return { examined, listError: page.error };
    }
    const pageItems = page.value.value.houseRollCallVotes;
    for (const item of orderNewestFirst(pageItems)) {
      examined += 1;
      if (endsOrderedWalk(run, item)) {
        return { examined };
      }
      await walkItem(run, item);
    }
    if (order === 'descending' && pageItems.length < pageSize) {
      return { examined };
    }
  }
  return { examined };
}

/**
 * True only for a 404. A redirect is also a `not-found` miss, but like a 410 or a body that is not
 * XML it says nothing about whether the roll call exists, and a persistent one would answer every
 * probe alike.
 */
function isPastNewestRollCall(miss: HttpMiss): boolean {
  return miss.kind === 'not-found' && miss.meta.status === CLERK_NO_SUCH_ROLL_CALL_STATUS;
}

/** The warn line when the probe stops at a roll it cannot load (P3). */
export const CLERK_PROBE_STOPPED_LOG_MESSAGE =
  'Clerk probe stopped: a roll call could not be loaded';

/**
 * After a list failure: `roll{N}.xml` from the highest stored roll + 1 until the first 404. The probe
 * stops at the first roll it cannot load, whatever the failure (M1-08 P3): a miss (a redirect, a body
 * that is not roll-call XML), a thrown item-class error (an `HttpSchemaMismatchError`, a
 * `SourceDataError`) or a transport failure after retries. That roll counts as failed; nothing past
 * it is requested. Only a 404 means "past the newest roll call". The step is already failed (its
 * list failed), so the watermark stays and the next run probes again.
 */
async function probeClerk(run: SessionRun): Promise<void> {
  const { deps } = run;
  const highest = (await deps.reader.maxStoredRollCall(run.sessionId, run.session)) ?? 0;
  const year = sessionYear(run.congress, run.session);
  for (let roll = highest + 1; roll <= highest + CLERK_MAX_PROBES_PER_RUN; roll += 1) {
    // M1-16: the probe fetches before processItem; a lost run lock stops it before the request.
    throwIfRunLockLost(deps.lockLost);
    const url = clerkRollCallUrl(year, roll);
    const sourceId = houseVoteSourceId(run.congress, run.session, roll);
    let fetched: HttpResult<ClerkRollCall> | undefined;
    let fetchError: unknown;
    try {
      fetched = await deps.houseClerk.getRollCall(url);
    } catch (error) {
      fetchError = error;
    }
    const probed = roll - highest - 1;
    if (fetched !== undefined && !fetched.ok && isPastNewestRollCall(fetched.error)) {
      deps.logger.info({ sourceId, probed }, 'Clerk probe reached the newest roll call');
      return;
    }
    const outcome = fetched;
    const result = await processItem({
      key: sourceId,
      previous: run.results,
      holdWatermarkAt: null,
      logger: deps.logger,
      lockLost: deps.lockLost,
      run: async () => {
        if (outcome === undefined) {
          throw fetchError;
        }
        if (!outcome.ok) {
          throw new HttpMissError(outcome.error);
        }
        const mapped = mapClerk(run, outcome.value, roll, url);
        return loadMapped(run, mapped, run.stored.get(sourceId), ['fallback'], mapped.vote.votedAt);
      },
    });
    run.results.push(result);
    if (result.kind === 'failed') {
      deps.logger.warn(
        {
          sourceId,
          probed,
          kind: failureKindOf(result.error),
          ...(outcome !== undefined && !outcome.ok
            ? { miss: outcome.error.kind, status: outcome.error.meta.status }
            : {}),
        },
        CLERK_PROBE_STOPPED_LOG_MESSAGE,
      );
      return;
    }
  }
  deps.logger.warn({ probes: CLERK_MAX_PROBES_PER_RUN }, 'Clerk probe stopped at its per-run cap');
}

async function executeHouseVotes(
  deps: FederalDependencies,
  options: FederalIngestOptions,
  session: CongressSession,
  since: Date | undefined,
): Promise<StepExecution> {
  const results: ItemResult[] = [];
  const seen: Date[] = [];
  let examined = 0;
  try {
    const sessionId = await deps.writer.ensureCongressSession(options.congress);
    const legislatorIds = await deps.reader.legislatorIdsByBioguide();
    const run: SessionRun = {
      deps,
      congress: options.congress,
      session,
      since,
      sessionId,
      stored: await deps.reader.storedHouseVotes(sessionId, session),
      context: { sessionId, legislatorIds, stateCode: TRACKED_STATE_CODE },
      results,
      seen,
    };
    const walk = await walkSession(run);
    examined = walk.examined;
    if (walk.listError === undefined) {
      return { results, fetched: examined, seen };
    }
    if (classifyItemError(walk.listError) === 'fatal') {
      // A bad key, an abort, or a programmer error: the Clerk cannot help.
      throw walk.listError;
    }
    // The primary source did not complete: keep the data fresh from the Clerk, but record the step
    // failed so the watermark does not advance past pages never visited.
    deps.logger.warn(
      { err: walk.listError, session },
      'house-vote list failed; probing the House Clerk',
    );
    try {
      await probeClerk(run);
    } catch (probeError) {
      if (!(probeError instanceof SourceUnavailableError)) {
        throw probeError;
      }
      deps.logger.error(
        { err: probeError },
        'Clerk probe stopped: the Clerk looks unavailable too',
      );
    }
    return { results, fetched: examined, seen, stepError: walk.listError };
  } catch (error) {
    return { results, fetched: examined, seen, stepError: error };
  }
}

/** Runs the House votes step: one report per session in `sessionsToIngest`. */
export async function runHouseVotesStep(
  deps: FederalDependencies,
  options: FederalIngestOptions,
): Promise<readonly StepReport[]> {
  const sessions = sessionsToIngest(options.congress, new Date(deps.clock.now()));
  const reports: StepReport[] = [];
  for (const session of sessions) {
    throwIfRunLockLost(deps.lockLost);
    const scope = houseVotesScope(options.congress, session);
    const previousWatermark = await deps.runs.lastSuccessfulWatermark(FEDERAL_SOURCE, scope);
    const since = resolveSince({
      explicitSince: options.explicitSince,
      lastSuccessfulWatermark: previousWatermark,
    });
    reports.push(
      await runStep(
        {
          runs: deps.runs,
          logger: deps.logger,
          clock: deps.clock,
          quota: deps.congressGov.rateLimitStatus,
          lockLost: deps.lockLost,
        },
        {
          scope,
          since,
          previousWatermark,
          execute: () => executeHouseVotes(deps, options, session, since),
        },
      ),
    );
  }
  return reports;
}
