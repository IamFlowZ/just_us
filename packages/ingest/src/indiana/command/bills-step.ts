/**
 * The bills step (design §4.3–§4.7): bills from the API (full, incremental U ∪ A, or --bill
 * batches) or from a validated bulk archive, one transaction per bill, then hydration of referenced
 * former members and the DB-only re-resolution pass.
 */

import { describeErrorForRun } from '../../common/errors.js';
import { optionalRunCounts } from '../../common/failure-kinds.js';
import { REJECTED_URL_LOG_MESSAGE } from '../../common/rejected-url.js';
import {
  earliestHoldAt,
  foldWatermark,
  partitionWatermarkHolds,
  type WatermarkHold,
} from '../../common/watermark.js';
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
import { type BillBundle, mapBillRecord } from '../map/map-bill.js';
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
import type { LoadedBulkArchive } from './bulk-archive-source.js';
import {
  addChamberCorrections,
  type ChamberCorrectionGroups,
  flushChamberCorrectionLog,
  NO_CHAMBER_CORRECTION_GROUPS,
} from './chamber-correction-log.js';
import { classifyIngestStop, type IngestStop, remainingRequestsToday } from './daily-budget.js';
import { digestCountsOf, digestWarnings, dryRunDigestCounts } from './digest-tally.js';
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
  finishStepRun,
  INDIANA_RUN_SOURCE,
  nowOf,
  recordStepProgress,
  runStoreOf,
  type StepContext,
  throwIfStepLockLost,
} from './ingest-context.js';
import { readObservationWindow } from './people-step.js';

/** The warn line of a vote restored under a different bill (P6). */
export const VOTE_MOVED_LOG_MESSAGE = 'Vote moved between bills';

/**
 * The warn line of a bill whose latest action the loader's SQL re-check rewrote (M2-18 U1): the
 * mapper's rule and the SQL rule disagree, which is a bug to file.
 */
export const LATEST_ACTION_CORRECTED_LOG_MESSAGE =
  'Latest action corrected by the SQL re-check; mapper and SQL rules disagree';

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
  /** Every failed bill with a known `updated_at`: each holds the watermark, for at most 7 days (P1). */
  readonly holds: WatermarkHold[];
  /** The failed bills' kinds, for `failedByKind` (M1-08 S2). */
  readonly failureKinds: string[];
  /** Votes restored under this run's bills after being removed under another bill (P6). */
  votesMoved: number;
  /** M2-18 U1. Bills whose latest action the in-transaction recompute corrected. */
  latestActionsCorrected: number;
  /** M2-18 U2. Source URLs the mapper refused. */
  rejectedUrls: number;
  /** M1-12 §12. Bills this run loaded (stored or unchanged): the keys a held bill is retried by. */
  readonly loadedBillIds: string[];
  /** M2-17. The run's chamber-rule corrections by (printed name, from, to); reassigned, never mutated. */
  chamberCorrectionGroups: ChamberCorrectionGroups;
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
    holds: [],
    failureKinds: [],
    votesMoved: 0,
    latestActionsCorrected: 0,
    rejectedUrls: 0,
    loadedBillIds: [],
    chamberCorrectionGroups: NO_CHAMBER_CORRECTION_GROUPS,
  };
}

/** The numeric count fields of the bills run (the optional S2 keys are merged at the end). */
type BillsCountKey = Exclude<
  keyof IndianaBillsRunCounts,
  | 'votesMoved'
  | 'latestActionsCorrected'
  | 'rejectedUrls'
  | 'failedByKind'
  | 'holdsExpired'
  | 'holdsExpiredOldestAt'
  | 'expiredHolds'
  | 'retriedKeys'
>;

function add(tally: BillsTally, increments: Partial<Record<BillsCountKey, number>>): void {
  const next: Record<BillsCountKey, number> = { ...tally.counts };
  for (const key of Object.keys(increments) as BillsCountKey[]) {
    next[key] += increments[key] ?? 0;
  }
  tally.counts = next;
}

/**
 * Counts and logs one bill that was not loaded, by kind. Its `updated_at` (ISO, when known) holds
 * the watermark, so the next default window covers the bill again (for at most 7 days, P1).
 */
function recordFailure(
  context: StepContext,
  tally: BillsTally,
  failure: BillMappingFailure,
  updatedAt: string | null,
): void {
  add(tally, { failed: 1 });
  tally.failures.push(failure);
  tally.failureKinds.push(failure.kind);
  const failedAt = updatedAt === null ? Number.NaN : Date.parse(updatedAt);
  if (!Number.isNaN(failedAt)) {
    tally.holds.push({
      key: failure.openstatesBillId ?? failure.identifier ?? '(unknown bill)',
      at: new Date(failedAt),
    });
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

/**
 * M2-14: counts the bill's chamber-rule corrections; M2-17: folds them into the run's groups, which
 * `runBillsStep` logs once per (printed name, from, to) at the end of the run. Called after a
 * successful load, or after mapping in a dry run, so a bill that fails contributes nothing.
 */
function noteChamberCorrections(tally: BillsTally, bundle: BillBundle): void {
  const corrected = bundle.chamberCorrections.filter(
    (correction) => correction.toLegislator !== null,
  ).length;
  add(tally, {
    positionsChamberCorrected: corrected,
    positionsChamberUnattributed: bundle.chamberCorrections.length - corrected,
  });
  tally.chamberCorrectionGroups = addChamberCorrections(
    tally.chamberCorrectionGroups,
    bundle.chamberCorrections,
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
  // M2-18 U2: refused source URLs, counted in dry runs too; the detail is field, reason, scheme and host.
  for (const issue of bundle.issues.filter((candidate) => candidate.kind === 'rejected-url')) {
    tally.rejectedUrls += 1;
    logger.warn(
      { openstatesBillId: record.openstatesBillId, detail: issue.detail },
      REJECTED_URL_LOG_MESSAGE,
    );
  }
  for (const message of digestWarnings(bundle.issues)) {
    // Ids only: never the digest text.
    logger.warn(
      { openstatesBillId: record.openstatesBillId, identifier: record.identifier },
      message,
    );
  }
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
      ...dryRunDigestCounts(bundle.digest, bundle.issues),
    });
    noteChamberCorrections(tally, bundle);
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
        message: describeErrorForRun(error),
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
  for (const moved of outcome.movedVotes) {
    logger.warn(
      {
        voteKey: moved.voteKey,
        fromBillSourceId: moved.fromBillSourceId,
        toBillSourceId: record.openstatesBillId,
      },
      VOTE_MOVED_LOG_MESSAGE,
    );
  }
  tally.votesMoved += outcome.movedVotes.length;
  if (outcome.latestActionCorrected) {
    tally.latestActionsCorrected += 1;
    logger.warn(
      { openstatesBillId: record.openstatesBillId, identifier: record.identifier },
      LATEST_ACTION_CORRECTED_LOG_MESSAGE,
    );
  }
  tally.loadedBillIds.push(record.openstatesBillId);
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
    ...digestCountsOf(outcome.digest, bundle.issues),
  });
  noteChamberCorrections(tally, bundle);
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
        throwIfStepLockLost(context);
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
    throwIfStepLockLost(context);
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
  tally: BillsTally,
): Promise<number> {
  const { db, openStates, logger } = context.dependencies;
  const drafts: LegislatorDraft[] = [];
  for (let start = 0; start < personIds.length; start += OPENSTATES_MAX_PERSON_IDS_PER_REQUEST) {
    throwIfStepLockLost(context);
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
          for (const issue of mapped.draft.issues.filter(
            (entry) => entry.kind === 'rejected-url',
          )) {
            tally.rejectedUrls += 1;
            logger.warn(
              { openstatesId: item.value.id, detail: issue.detail },
              REJECTED_URL_LOG_MESSAGE,
            );
          }
          drafts.push(mapped.draft);
        }
      }
    }
  }
  if (drafts.length === 0) {
    return 0;
  }
  throwIfStepLockLost(context);
  const { existingSlugBySourceId, takenSlugs } = await readLegislatorSlugs(db);
  await loadPeople(db, {
    drafts,
    slugs: assignLegislatorSlugs(drafts, existingSlugBySourceId, takenSlugs),
    window: await readObservationWindow(db, nowOf(context)),
    mode: 'referenced',
    deactivateMissing: false,
    lockLost: context.lockLost,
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
            : [
                // loadPeople opens a seat with the database default, a derived start (M2-17).
                {
                  chamber: draft.seat.chamber,
                  startOn: termStartOn,
                  endOn: null,
                  startSource: 'derived',
                },
              ],
        slug: null,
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
 * The run's watermark: `--bill` never moves it; otherwise `foldWatermark` over the archive's
 * Generated At (bulk) or the latest `updated_at` seen (full, incremental), held at the failed bills'
 * `updated_at` that are within the 7-day cap (`activeHolds`, P1).
 */
function watermarkFor(
  mode: BillSyncMode,
  previous: Date | null,
  tally: BillsTally,
  bulk: LoadedBulkArchive | null,
  activeHolds: readonly Date[],
): Date | null {
  switch (mode.kind) {
    case 'identifiers':
      return previous;
    case 'bulk':
      return foldWatermark({
        previous,
        seen: bulk === null ? [] : [new Date(bulk.readme.generatedAt)],
        holds: activeHolds,
      });
    case 'full':
    case 'incremental':
      return foldWatermark({
        previous,
        seen: tally.maxUpdatedAt === null ? [] : [new Date(tally.maxUpdatedAt)],
        holds: activeHolds,
      });
  }
}

/** The bills step's holds at the cap: active instants, the expired count and the oldest expired instant. */
interface PartitionedBillHolds {
  readonly active: readonly Date[];
  readonly expired: number;
  /** M1-12. Kept on the run row so QA can keep the expiry on record. */
  readonly oldestExpiredAt: Date | null;
  /** M1-12 §12. The expired holds themselves. */
  readonly expiredHolds: readonly WatermarkHold[];
}

const NO_BILL_HOLDS: PartitionedBillHolds = Object.freeze({
  active: [],
  expired: 0,
  oldestExpiredAt: null,
  expiredHolds: [],
});

/**
 * Splits the failed bills' holds at the cap (P1) and logs the expired ones; `--bill` runs never move
 * the watermark, so their holds neither hold nor expire. On a first bulk or full run of a closed
 * session, failed bills are usually older than the cap: reported, and retried by the next `--full`.
 */
function partitionBillHolds(
  context: StepContext,
  mode: BillSyncMode,
  tally: BillsTally,
  scope: string,
): PartitionedBillHolds {
  if (mode.kind === 'identifiers') {
    return NO_BILL_HOLDS;
  }
  const { active, expired } = partitionWatermarkHolds(tally.holds, nowOf(context));
  if (expired.length > 0) {
    context.dependencies.logger.warn(
      { scope, holds: expired.map((hold) => ({ key: hold.key, at: hold.at.toISOString() })) },
      'watermark hold expired',
    );
  }
  return {
    active: active.map((hold) => hold.at),
    expired: expired.length,
    oldestExpiredAt: earliestHoldAt(expired),
    expiredHolds: expired,
  };
}

/** A full or bulk run rescans the whole session (§12 (a)); other runs record the bills they retried. */
function coversWholeSession(mode: BillSyncMode): boolean {
  return mode.kind === 'full' || mode.kind === 'bulk';
}

/** The S2 keys of the tally: present only when non-zero. */
function withOptionalCounts(
  tally: BillsTally,
  counts: IndianaBillsRunCounts,
  holds: Pick<PartitionedBillHolds, 'expired' | 'oldestExpiredAt' | 'expiredHolds'>,
  fullPass: boolean,
): IndianaBillsRunCounts {
  return {
    ...counts,
    ...optionalRunCounts({
      failureKinds: tally.failureKinds,
      holdsExpired: holds.expired,
      holdsExpiredOldestAt: holds.oldestExpiredAt,
      expiredHolds: holds.expiredHolds,
      retriedKeys: fullPass ? undefined : tally.loadedBillIds,
      votesMoved: tally.votesMoved,
      latestActionsCorrected: tally.latestActionsCorrected,
      rejectedUrls: tally.rejectedUrls,
    }),
  };
}

/**
 * Runs `indiana:bills:{session}`. A quota stop ends it `stopped` (run row failed with
 * OPENSTATES_QUOTA_STOP, no watermark) after the DB-only re-resolution; other errors finish the
 * run `failed` and propagate. A lost run lock (M1-16) is one of them: it is checked before every
 * bill, hydration batch and the re-resolution, and the row keeps the counts reached so far.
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
  const previousWatermark = await runStoreOf(dependencies).lastSuccessfulWatermark(
    INDIANA_RUN_SOURCE,
    scope,
  );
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
        add(tally, { peopleHydrated: await hydrateReferencedPeople(context, toHydrate, tally) });
      }
    } catch (error) {
      stop = classifyIngestStop(error);
      if (stop === null) {
        throw error;
      }
      logger.warn({ stop }, 'Open States quota reached; stopping cleanly');
    }
    // M1-16: the re-resolution pass writes too; a run that lost its lock fails before it.
    throwIfStepLockLost(context);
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
    // M1-16: a lock lost during re-resolution fails the row and moves no watermark.
    throwIfStepLockLost(context);
    const holds =
      stop === null ? partitionBillHolds(context, mode.value, tally, scope) : NO_BILL_HOLDS;
    tally.counts = withOptionalCounts(
      tally,
      { ...tally.counts, apiRequests: requestMeter.stepRequests() },
      holds,
      coversWholeSession(mode.value),
    );
    const watermark =
      stop === null
        ? watermarkFor(mode.value, previousWatermark, tally, input.bulk, holds.active)
        : null;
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
    const failedCounts = withOptionalCounts(
      tally,
      { ...tally.counts, apiRequests: requestMeter.stepRequests() },
      NO_BILL_HOLDS,
      coversWholeSession(mode.value),
    );
    await finishStepRun(context, runId, {
      status: 'failed',
      counts: failedCounts,
      watermark: null,
      error: describeErrorForRun(error),
    });
    throw error;
  } finally {
    // M2-17 §4.7: once per run, after the run row is finished (success or quota stop), or on the
    // error path before the error propagates, so bills loaded before a failure are still logged.
    flushChamberCorrectionLog(logger, tally.chamberCorrectionGroups);
  }
}
