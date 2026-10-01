/**
 * The bills step (design §4.3–§4.7): bills from the API (full, incremental U ∪ A, or --bill
 * batches) or from a validated bulk archive, one transaction per bill, then hydration of referenced
 * former members and the DB-only re-resolution pass.
 */

import type { OpenStatesBillsQuery } from '../client/urls.js';
import {
  indianaBillsScope,
  OPENSTATES_MAX_IDENTIFIERS_PER_REQUEST,
  OPENSTATES_MAX_PERSON_IDS_PER_REQUEST,
} from '../constants.js';
import { OpenStatesVoteKeyConflictError } from '../errors.js';
import { isUniqueViolation, loadBillBundle } from '../load/load-bill-bundle.js';
import { loadPeople, readLegislatorSlugs } from '../load/load-people.js';
import { type ExistingBillState, readExistingBillState } from '../load/read-existing-bill-state.js';
import { readVoterDirectoryEntries } from '../load/read-voter-directory.js';
import { reresolveUnresolved, type UnresolvedNameCount } from '../load/reresolve-unresolved.js';
import { assignLegislatorSlugs } from '../map/assign-slugs.js';
import { mapBillRecord } from '../map/map-bill.js';
import { type LegislatorDraft, mapPerson } from '../map/map-person.js';
import type { BillMappingFailure, MappingIssueKind } from '../map/mapping-issues.js';
import { deriveTermStart } from '../map/term-dates.js';
import { toBillRecordFromApi } from '../records/api-bill-record.js';
import type { OpenStatesBillRecord } from '../records/bill-record.js';
import { NO_PREVIOUS_RESOLUTIONS } from '../resolve/resolve-vote-positions.js';
import {
  buildVoterDirectory,
  type VoterDirectory,
  type VoterDirectoryEntry,
} from '../resolve/voter-directory.js';
import { findLastSuccessfulWatermark } from '../support/ingest-run-log.js';
import { foldBillsWatermark } from './bills-watermark.js';
import type { LoadedBulkArchive } from './bulk-archive-source.js';
import { classifyIngestStop, type IngestStop, remainingRequestsToday } from './daily-budget.js';
import {
  type BillSyncMode,
  type IndianaIngestFlags,
  resolveBillSyncMode,
} from './indiana-options.js';
import {
  EMPTY_BILLS_COUNTS,
  type IndianaBillsRunCounts,
  type MotionTextCount,
  type StepReport,
} from './indiana-report.js';
import {
  beginStepRun,
  describeQuotaStop,
  describeRunError,
  finishStepRun,
  nowOf,
  recordStepProgress,
  type StepContext,
} from './ingest-context.js';
import { readObservationWindow } from './people-step.js';

/** Bulk progress is recorded every this many bills. */
export const BULK_PROGRESS_INTERVAL = 50;
/** The report lists at most this many failures and 'other' motion texts (all are logged). */
export const REPORT_LIST_LIMIT = 20;
/** Requests beyond the bills pages: hydration batches and headroom (design §4.6 projection). */
const PROJECTION_HEADROOM_REQUESTS = 2;

/** The session the bills step works on. */
export interface TargetSession {
  readonly identifier: string;
  readonly id: string;
}

/** What the bills step returns. */
export interface BillsStepResult {
  readonly report: StepReport<IndianaBillsRunCounts>;
  readonly mode: BillSyncMode;
  readonly stop: IngestStop | null;
  readonly failures: readonly BillMappingFailure[];
  readonly otherMotionTexts: readonly MotionTextCount[];
  readonly unresolvedVoterNames: readonly UnresolvedNameCount[];
  readonly wouldHydratePersonIds: number;
}

/** Mutable tallies of one bills step; local to the step, never shared. */
interface BillsTally {
  counts: IndianaBillsRunCounts;
  readonly processedBillIds: Set<string>;
  readonly referencedPersonIds: Set<string>;
  /** Person ids several legislators claim (reported once each). */
  readonly conflictingPersonIds: Set<string>;
  readonly failures: BillMappingFailure[];
  readonly otherMotionTexts: Map<string, number>;
  readonly unresolvedNames: Map<string, UnresolvedNameCount>;
  maxUpdatedAt: string | null;
  /** Epoch ms of the oldest `updated_at` among failed bills: the watermark is held there. */
  oldestFailedUpdatedAt: number | null;
}

function createTally(): BillsTally {
  return {
    counts: EMPTY_BILLS_COUNTS,
    processedBillIds: new Set(),
    referencedPersonIds: new Set(),
    conflictingPersonIds: new Set(),
    failures: [],
    otherMotionTexts: new Map(),
    unresolvedNames: new Map(),
    maxUpdatedAt: null,
    oldestFailedUpdatedAt: null,
  };
}

/** The count fields of the bills run. */
type BillsCountKey = keyof IndianaBillsRunCounts & keyof typeof EMPTY_BILLS_COUNTS;

function add(tally: BillsTally, increments: Partial<Record<BillsCountKey, number>>): void {
  const next: Record<BillsCountKey, number> = { ...tally.counts };
  for (const key of Object.keys(increments) as BillsCountKey[]) {
    next[key] += increments[key] ?? 0;
  }
  tally.counts = next;
}

/**
 * Counts and logs one bill that was not loaded. Its `updated_at` (ISO, when known) holds the
 * watermark, so the next default window covers the bill again.
 */
function recordFailure(
  context: StepContext,
  tally: BillsTally,
  failure: BillMappingFailure,
  updatedAt: string | null,
): void {
  add(tally, { failed: 1 });
  tally.failures.push(failure);
  const failedAt = updatedAt === null ? Number.NaN : Date.parse(updatedAt);
  if (
    !Number.isNaN(failedAt) &&
    (tally.oldestFailedUpdatedAt === null || failedAt < tally.oldestFailedUpdatedAt)
  ) {
    tally.oldestFailedUpdatedAt = failedAt;
  }
  context.dependencies.logger.warn(
    {
      openstatesBillId: failure.openstatesBillId,
      identifier: failure.identifier,
      kind: failure.kind,
      detail: failure.message,
    },
    'Indiana bill not loaded',
  );
}

/**
 * Logs and counts, once per step, each person id several stored legislators claim. The directory
 * has already dropped it (it resolves to nobody), so the run continues.
 */
function notePersonIdConflicts(
  context: StepContext,
  tally: BillsTally,
  directory: VoterDirectory,
): void {
  for (const conflict of directory.personIdConflicts) {
    if (tally.conflictingPersonIds.has(conflict.personId)) {
      continue;
    }
    tally.conflictingPersonIds.add(conflict.personId);
    add(tally, { personIdConflicts: 1 });
    context.dependencies.logger.warn(
      { personId: conflict.personId, legislatorIds: conflict.legislatorIds },
      'Several legislators claim one Open States person id; it resolves to nobody',
    );
  }
}

function issueCount(
  issues: readonly { readonly kind: MappingIssueKind }[],
  kind: MappingIssueKind,
): number {
  return issues.filter((issue) => issue.kind === kind).length;
}

/**
 * The bulk stale guard: the stored detail was fetched after the archive was generated. It compares
 * `detail_fetched_at`, not `source_updated_at`, because a new vote never changes a bill's
 * `updated_at`: an older archive would otherwise mark the later votes removed.
 */
function isStoredDetailNewer(
  existing: ExistingBillState | null,
  record: OpenStatesBillRecord,
): boolean {
  return (
    existing?.storedDetailFetchedAt != null &&
    Date.parse(existing.storedDetailFetchedAt) > Date.parse(record.fetchedAt)
  );
}

/** Maps and (unless dry run) loads one bill, updating the tallies. */
async function processBillRecord(
  context: StepContext,
  input: {
    readonly record: OpenStatesBillRecord;
    readonly session: TargetSession;
    readonly directory: VoterDirectory;
    readonly staleGuard: boolean;
  },
  tally: BillsTally,
): Promise<void> {
  const { record, session, directory } = input;
  const { db, logger } = context.dependencies;
  if (tally.processedBillIds.has(record.openstatesBillId)) {
    add(tally, { duplicatesInRun: 1 });
    return;
  }
  tally.processedBillIds.add(record.openstatesBillId);
  if (record.sessionIdentifier !== session.identifier) {
    recordFailure(
      context,
      tally,
      {
        kind: 'record-schema',
        openstatesBillId: record.openstatesBillId,
        identifier: record.identifier,
        message: `bill belongs to session ${record.sessionIdentifier}, not ${session.identifier}`,
      },
      record.updatedAt,
    );
    return;
  }
  if (
    record.updatedAt !== null &&
    (tally.maxUpdatedAt === null || record.updatedAt > tally.maxUpdatedAt)
  ) {
    tally.maxUpdatedAt = record.updatedAt;
  }
  const existing = await readExistingBillState(db, record.openstatesBillId);
  if (input.staleGuard && isStoredDetailNewer(existing, record)) {
    add(tally, { skipped: 1 });
    logger.debug(
      { openstatesBillId: record.openstatesBillId, reason: 'database-newer' },
      'Bulk bill skipped: the API refreshed it after the snapshot',
    );
    return;
  }
  const mapped = mapBillRecord(record, {
    sessionId: session.id,
    sessionIdentifier: session.identifier,
    directory,
    previous: existing?.previous ?? NO_PREVIOUS_RESOLUTIONS,
  });
  if (!mapped.ok) {
    recordFailure(context, tally, mapped.error, record.updatedAt);
    return;
  }
  const bundle = mapped.value;
  for (const personId of bundle.referencedPersonIds) {
    tally.referencedPersonIds.add(personId);
  }
  for (const issue of bundle.issues.filter((candidate) => candidate.kind === 'motion-kind-other')) {
    tally.otherMotionTexts.set(issue.detail, (tally.otherMotionTexts.get(issue.detail) ?? 0) + 1);
  }
  add(tally, {
    voteKeyFallbacks: issueCount(bundle.issues, 'vote-key-fallback'),
    motionKindOther: issueCount(bundle.issues, 'motion-kind-other'),
    motionKindFromAction: bundle.motionKindBases.filter((basis) => basis === 'roll-call-action')
      .length,
    voteCountMismatches: issueCount(bundle.issues, 'vote-count-mismatch'),
  });
  if (context.dryRun) {
    for (const name of bundle.unresolvedVoterNames) {
      const key = `${name.chamber}:${name.name}`;
      const previous = tally.unresolvedNames.get(key);
      tally.unresolvedNames.set(key, { ...name, count: (previous?.count ?? 0) + 1 });
    }
    add(tally, {
      inserted: existing === null ? 1 : 0,
      updated: existing === null ? 0 : 1,
      positionsUnresolved: bundle.unresolvedVoterNames.length,
      sponsorshipsUnresolved: bundle.unresolvedSponsorships,
    });
    return;
  }
  let outcome: Awaited<ReturnType<typeof loadBillBundle>>;
  try {
    outcome = await loadBillBundle(db, bundle, existing);
  } catch (error) {
    if (!(error instanceof OpenStatesVoteKeyConflictError) && !isUniqueViolation(error)) {
      throw error;
    }
    recordFailure(
      context,
      tally,
      {
        kind: 'load-conflict',
        openstatesBillId: record.openstatesBillId,
        identifier: record.identifier,
        message: describeRunError(error),
      },
      record.updatedAt,
    );
    return;
  }
  if (outcome.removedVoteKeys.length > 0) {
    logger.info(
      { openstatesBillId: record.openstatesBillId, removedVoteKeys: outcome.removedVoteKeys },
      'Votes vanished upstream; marked removed',
    );
  }
  const unchanged = existing !== null && existing.storedSourceUpdatedAt === record.updatedAt;
  const children = [outcome.sponsorships, outcome.actions, outcome.versions, outcome.positions];
  add(tally, {
    inserted: outcome.billOutcome === 'inserted' ? 1 : 0,
    updated: outcome.billOutcome !== 'inserted' && !unchanged ? 1 : 0,
    unchanged: outcome.billOutcome !== 'inserted' && unchanged ? 1 : 0,
    restored: children.reduce((sum, set) => sum + set.restored, 0) + outcome.votesRestored,
    removed: children.reduce((sum, set) => sum + set.removed, 0) + outcome.votesRemoved,
    votesInserted: outcome.votesInserted,
    votesChanged: outcome.votesChanged,
    votesUnchanged: outcome.votesUnchanged,
    votesRestored: outcome.votesRestored,
    votesRemoved: outcome.votesRemoved,
  });
}

/** The API queries of a mode, in order (incremental: stream U, then stream A). */
function apiQueries(mode: BillSyncMode, session: string): readonly OpenStatesBillsQuery[] {
  switch (mode.kind) {
    case 'full':
      return [{ kind: 'session', session }];
    case 'incremental':
      return [
        { kind: 'updated-since', session, updatedSince: mode.updatedSince },
        { kind: 'action-since', session, actionSince: mode.actionSince },
      ];
    case 'identifiers': {
      const batches: OpenStatesBillsQuery[] = [];
      for (
        let start = 0;
        start < mode.identifiers.length;
        start += OPENSTATES_MAX_IDENTIFIERS_PER_REQUEST
      ) {
        batches.push({
          kind: 'identifiers',
          session,
          identifiers: mode.identifiers.slice(
            start,
            start + OPENSTATES_MAX_IDENTIFIERS_PER_REQUEST,
          ),
        });
      }
      return batches;
    }
    case 'bulk':
      return [];
  }
}

async function readApiBills(
  context: StepContext,
  input: {
    readonly mode: BillSyncMode;
    readonly session: TargetSession;
    readonly directory: VoterDirectory;
    readonly runId: string | null;
  },
  tally: BillsTally,
): Promise<void> {
  const { openStates, budget, requestMeter, logger } = context.dependencies;
  let projected = false;
  for (const query of apiQueries(input.mode, input.session.identifier)) {
    for await (const page of openStates.listBills(query)) {
      if (!projected) {
        projected = true;
        const needed = page.maxPage - 1 + PROJECTION_HEADROOM_REQUESTS;
        const left = remainingRequestsToday(budget, requestMeter.requestsToday(), nowOf(context));
        if (left < needed) {
          logger.warn(
            { remaining: left, needed, maxPage: page.maxPage },
            'The daily Open States budget may not cover this scan; continuing (newest bills load first)',
          );
        }
      }
      for (const item of page.items) {
        add(tally, { fetched: 1 });
        if (!item.ok) {
          recordFailure(
            context,
            tally,
            {
              kind: 'record-schema',
              openstatesBillId: item.error.openstatesId,
              identifier: null,
              message: item.error.issues
                .map((issue) => `${issue.path}: ${issue.message}`)
                .join('; '),
            },
            item.error.updatedAt,
          );
          continue;
        }
        await processBillRecord(
          context,
          {
            record: toBillRecordFromApi(item.value, page.meta.fetchedAt),
            session: input.session,
            directory: input.directory,
            staleGuard: false,
          },
          tally,
        );
      }

      tally.counts = { ...tally.counts, apiRequests: requestMeter.stepRequests() };
      await recordStepProgress(context, input.runId, tally.counts);
    }
  }
}

async function readBulkBills(
  context: StepContext,
  input: {
    readonly bulk: LoadedBulkArchive;
    readonly session: TargetSession;
    readonly directory: VoterDirectory;
    readonly runId: string | null;
  },
  tally: BillsTally,
): Promise<void> {
  const { assembly } = input.bulk;
  if (assembly.votesWithoutBill > 0) {
    context.dependencies.logger.warn(
      { votesWithoutBill: assembly.votesWithoutBill },
      'Bulk archive has votes without a bill; skipped',
    );
  }
  for (const failure of assembly.failures) {
    add(tally, { fetched: 1 });
    // A bulk bill has no updated_at of its own (only the archive's Generated At): nothing to hold.
    recordFailure(context, tally, failure, null);
  }
  for (const [index, record] of assembly.records.entries()) {
    add(tally, { fetched: 1 });
    await processBillRecord(
      context,
      { record, session: input.session, directory: input.directory, staleGuard: true },
      tally,
    );
    if ((index + 1) % BULK_PROGRESS_INTERVAL === 0) {
      await recordStepProgress(context, input.runId, tally.counts);
    }
  }
}

/** Former members referenced by id and unknown to the directory, fetched by id and loaded inactive. */
async function hydrateReferencedPeople(
  context: StepContext,
  personIds: readonly string[],
): Promise<number> {
  const { db, openStates, logger } = context.dependencies;
  const drafts: LegislatorDraft[] = [];
  for (let start = 0; start < personIds.length; start += OPENSTATES_MAX_PERSON_IDS_PER_REQUEST) {
    const ids = personIds.slice(start, start + OPENSTATES_MAX_PERSON_IDS_PER_REQUEST);
    for await (const page of openStates.listPeople({ kind: 'ids', ids })) {
      for (const item of page.items) {
        if (!item.ok) {
          logger.warn(
            { openstatesId: item.error.openstatesId, issues: item.error.issues },
            'Referenced person failed its schema',
          );
          continue;
        }
        const mapped = mapPerson(item.value, 'referenced');
        if (mapped.kind === 'legislator') {
          drafts.push(mapped.draft);
        }
      }
    }
  }
  if (drafts.length === 0) {
    return 0;
  }
  const { existingSlugBySourceId, takenSlugs } = await readLegislatorSlugs(db);
  await loadPeople(db, {
    drafts,
    slugs: assignLegislatorSlugs(drafts, existingSlugBySourceId, takenSlugs),
    window: await readObservationWindow(db, nowOf(context)),
    mode: 'referenced',
    deactivateMissing: false,
  });
  return drafts.length;
}

/**
 * A dry run loads no people, so the roster it fetched joins the stored directory: each person not
 * stored yet gets a placeholder legislator id and the seat the load would have opened.
 */
function withUnloadedRoster(
  stored: readonly VoterDirectoryEntry[],
  roster: readonly LegislatorDraft[],
  termStartOn: string,
): readonly VoterDirectoryEntry[] {
  const storedPersonIds = new Set(stored.flatMap((entry) => entry.personIds));
  const unloaded = roster
    .filter((draft) => !storedPersonIds.has(draft.row.sourceId))
    .map(
      (draft): VoterDirectoryEntry => ({
        legislatorId: `dry-run:${draft.row.sourceId}`,
        personIds: [draft.row.sourceId],
        displayName: draft.row.displayName,
        givenName: draft.row.givenName,
        familyName: draft.row.familyName,
        otherNames: draft.otherNames,
        chambers: draft.seat === null ? [] : [draft.seat.chamber],
        terms:
          draft.seat === null
            ? []
            : [{ chamber: draft.seat.chamber, startOn: termStartOn, endOn: null }],
      }),
    );
  return [...stored, ...unloaded];
}

function topEntries<T>(
  entries: readonly T[],
  compare: (left: T, right: T) => number,
): readonly T[] {
  return [...entries].sort(compare).slice(0, REPORT_LIST_LIMIT);
}

/**
 * The run's watermark: `--bill` never moves it; otherwise foldBillsWatermark over the archive's
 * Generated At (bulk) or the latest `updated_at` seen (full, incremental), held at the oldest failed
 * bill's `updated_at`.
 */
function watermarkFor(
  mode: BillSyncMode,
  previous: Date | null,
  tally: BillsTally,
  bulk: LoadedBulkArchive | null,
): Date | null {
  const oldestFailedUpdatedAt =
    tally.oldestFailedUpdatedAt === null ? null : new Date(tally.oldestFailedUpdatedAt);
  switch (mode.kind) {
    case 'identifiers':
      return previous;
    case 'bulk':
      return foldBillsWatermark({
        previous,
        seen: bulk === null ? null : new Date(bulk.readme.generatedAt),
        oldestFailedUpdatedAt,
      });
    case 'full':
    case 'incremental':
      return foldBillsWatermark({
        previous,
        seen: tally.maxUpdatedAt === null ? null : new Date(tally.maxUpdatedAt),
        oldestFailedUpdatedAt,
      });
  }
}

/**
 * Runs `indiana:bills:{session}`. A quota stop ends it `stopped` (run row failed with
 * OPENSTATES_QUOTA_STOP, no watermark) after the DB-only re-resolution; other errors finish the
 * run `failed` and propagate.
 */
export async function runBillsStep(
  context: StepContext,
  input: {
    readonly flags: IndianaIngestFlags;
    readonly session: TargetSession;
    readonly bulk: LoadedBulkArchive | null;
    /** The roster the people step fetched; used only by a dry run, which loaded none of it. */
    readonly roster: readonly LegislatorDraft[];
  },
): Promise<BillsStepResult> {
  const { dependencies } = context;
  const { db, logger, requestMeter } = dependencies;
  const scope = indianaBillsScope(input.session.identifier);
  const previousWatermark = await findLastSuccessfulWatermark(db, scope);
  const mode = resolveBillSyncMode(input.flags, previousWatermark);
  if (!mode.ok) {
    throw mode.error;
  }
  const since = mode.value.kind === 'incremental' ? mode.value.updatedSince : null;
  const runId = await beginStepRun(context, scope, since);
  const tally = createTally();
  let stop: IngestStop | null = null;
  let wouldHydratePersonIds = 0;
  let unresolvedVoterNames: readonly UnresolvedNameCount[] = [];
  try {
    const storedEntries = await readVoterDirectoryEntries(db);
    const directory = buildVoterDirectory(
      context.dryRun
        ? withUnloadedRoster(
            storedEntries,
            input.roster,
            deriveTermStart(await readObservationWindow(db, nowOf(context))).date,
          )
        : storedEntries,
    );
    notePersonIdConflicts(context, tally, directory);
    try {
      if (input.bulk !== null) {
        await readBulkBills(
          context,
          { bulk: input.bulk, session: input.session, directory, runId },
          tally,
        );
      } else {
        await readApiBills(
          context,
          { mode: mode.value, session: input.session, directory, runId },
          tally,
        );
      }
      // A conflicting id is known (to several legislators): hydrating it again would not help.
      const toHydrate = [...tally.referencedPersonIds].filter(
        (personId) =>
          directory.byPersonId.get(personId) === undefined &&
          !tally.conflictingPersonIds.has(personId),
      );
      if (context.dryRun) {
        wouldHydratePersonIds = toHydrate.length;
      } else if (toHydrate.length > 0) {
        add(tally, { peopleHydrated: await hydrateReferencedPeople(context, toHydrate) });
      }
    } catch (error) {
      stop = classifyIngestStop(error);
      if (stop === null) {
        throw error;
      }
      logger.warn({ stop }, 'Open States quota reached; stopping cleanly');
    }
    if (context.dryRun) {
      unresolvedVoterNames = topEntries(
        [...tally.unresolvedNames.values()],
        (left, right) => right.count - left.count || (left.name < right.name ? -1 : 1),
      );
    } else {
      const refreshed = buildVoterDirectory(await readVoterDirectoryEntries(db));
      notePersonIdConflicts(context, tally, refreshed);
      const reresolution = await reresolveUnresolved(db, refreshed, input.session.id);
      unresolvedVoterNames = reresolution.unresolvedVoterNames;
      tally.counts = {
        ...tally.counts,
        positionsReresolved: reresolution.positionsResolved,
        sponsorshipsReresolved: reresolution.sponsorshipsResolved,
        positionsUnresolved: reresolution.positionsUnresolved,
        sponsorshipsUnresolved: reresolution.sponsorshipsUnresolved,
      };
    }
    tally.counts = { ...tally.counts, apiRequests: requestMeter.stepRequests() };
    const watermark =
      stop === null ? watermarkFor(mode.value, previousWatermark, tally, input.bulk) : null;
    const error = stop === null ? null : describeQuotaStop(stop, dependencies.budget);
    await finishStepRun(context, runId, {
      status: stop === null ? 'succeeded' : 'failed',
      counts: tally.counts,
      watermark,
      error,
    });
    return {
      report: {
        scope,
        runId,
        status: stop === null ? 'succeeded' : 'stopped',
        counts: tally.counts,
        watermark: watermark?.toISOString() ?? null,
        error,
      },
      mode: mode.value,
      stop,
      failures: tally.failures.slice(0, REPORT_LIST_LIMIT),
      otherMotionTexts: topEntries(
        [...tally.otherMotionTexts.entries()].map(([text, count]) => ({ text, count })),
        (left, right) => right.count - left.count || (left.text < right.text ? -1 : 1),
      ),
      unresolvedVoterNames,
      wouldHydratePersonIds,
    };
  } catch (error) {
    const failedCounts: IndianaBillsRunCounts = {
      ...tally.counts,
      apiRequests: requestMeter.stepRequests(),
    };
    await finishStepRun(context, runId, {
      status: 'failed',
      counts: failedCounts,
      watermark: null,
      error: describeRunError(error),
    });
    throw error;
  }
}
