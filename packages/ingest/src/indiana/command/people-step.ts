/**
 * The people step (design §4.2): the current roster from /people, the completeness gate, slugs,
 * one transaction per legislator (identifiers, term reconciliation), and the deactivation sweep.
 */

import { type DatabaseExecutor, legislativeSessions } from '@just-us/db';
import { and, eq, lte, sql } from 'drizzle-orm';
import { describeErrorForRun } from '../../common/errors.js';
import { optionalRunCounts } from '../../common/failure-kinds.js';
import { createIngestRunStore } from '../../common/ingest-run-store.js';
import { INDIANA_INGEST_SCOPES, MINIMUM_CURRENT_ROSTER_SIZE } from '../constants.js';
import { OpenStatesRosterIncompleteError } from '../errors.js';
import { loadPeople, readLegislatorSlugs } from '../load/load-people.js';
import { assignLegislatorSlugs } from '../map/assign-slugs.js';
import { toIndianaLocalDate } from '../map/calendar-dates.js';
import { type LegislatorDraft, mapPerson } from '../map/map-person.js';
import type { BillFailureKind } from '../map/mapping-issues.js';
import type { ObservationWindow } from '../map/term-dates.js';
import { classifyIngestStop, type IngestStop } from './daily-budget.js';
import {
  EMPTY_PEOPLE_COUNTS,
  type IndianaPeopleRunCounts,
  type StepReport,
} from './indiana-report.js';
import {
  beginStepRun,
  describeQuotaStop,
  finishStepRun,
  INDIANA_RUN_SOURCE,
  nowOf,
  type StepContext,
  throwIfStepLockLost,
} from './ingest-context.js';

/** The failure kind of a person record that failed its schema (the bills step's 'record-schema'). */
export const PERSON_SCHEMA_FAILURE_KIND = 'record-schema' satisfies BillFailureKind;

/** What the people step returns. */
export interface PeopleStepResult {
  readonly report: StepReport<IndianaPeopleRunCounts>;
  readonly stop: IngestStop | null;
  /** The roster as fetched; a dry run resolves voters against it, since it loaded nothing. */
  readonly roster: readonly LegislatorDraft[];
}

/** P, R and S′ of design §3.6, from the run log and the stored sessions. */
export async function readObservationWindow(
  executor: DatabaseExecutor,
  now: Date,
): Promise<ObservationWindow> {
  const observedOn = toIndianaLocalDate(now);
  // Reads only: the store's clock is pinned at the observation instant.
  const previousRunStart = await createIngestRunStore(executor, {
    now: () => now.getTime(),
  }).lastSuccessfulRunStart(INDIANA_RUN_SOURCE, INDIANA_INGEST_SCOPES.people);
  const [latest] = await executor
    .select({ startOn: sql<string | null>`max(${legislativeSessions.startOn})` })
    .from(legislativeSessions)
    .where(
      and(eq(legislativeSessions.level, 'state'), lte(legislativeSessions.startOn, observedOn)),
    );
  return {
    previousObservedOn: previousRunStart === null ? null : toIndianaLocalDate(previousRunStart),
    observedOn,
    latestStartedSessionStartOn: latest?.startOn ?? null,
  };
}

interface RosterFetch {
  readonly drafts: readonly LegislatorDraft[];
  readonly fetched: number;
  readonly skipped: number;
  readonly failed: number;
  readonly totalItems: number;
}

/** Mutable roster tallies, local to one people step: what a step that stops early still reports. */
interface RosterProgress {
  fetched: number;
  skipped: number;
  failed: number;
}

/**
 * The roster tallies as run counts. Every failed person failed its schema, so `failedByKind` sums to
 * `failed` (M1-08 S2), as on the complete-roster path.
 */
function rosterProgressCounts(
  progress: Readonly<RosterProgress>,
): Pick<IndianaPeopleRunCounts, 'fetched' | 'skipped' | 'failed' | 'failedByKind'> {
  return {
    fetched: progress.fetched,
    skipped: progress.skipped,
    failed: progress.failed,
    ...optionalRunCounts({
      failureKinds: Array.from({ length: progress.failed }, () => PERSON_SCHEMA_FAILURE_KIND),
    }),
  };
}

async function fetchCurrentRoster(
  context: StepContext,
  progress: RosterProgress,
): Promise<RosterFetch> {
  const { openStates, logger } = context.dependencies;
  const drafts: LegislatorDraft[] = [];
  let totalItems = 0;
  for await (const page of openStates.listPeople({ kind: 'current' })) {
    totalItems = page.totalItems;
    for (const item of page.items) {
      throwIfStepLockLost(context);
      progress.fetched += 1;
      if (!item.ok) {
        progress.failed += 1;
        logger.warn(
          { openstatesId: item.error.openstatesId, issues: item.error.issues },
          'Open States person failed its schema; not loaded',
        );
        continue;
      }
      const mapped = mapPerson(item.value, 'current');
      if (mapped.kind === 'skipped') {
        progress.skipped += 1;
        continue;
      }
      for (const issue of mapped.draft.issues) {
        logger.warn({ issue }, 'Open States person mapping issue');
      }
      drafts.push(mapped.draft);
    }
  }
  return { drafts, ...progress, totalItems };
}

function latestUpdatedAt(drafts: readonly LegislatorDraft[]): Date | null {
  const times = drafts.map((draft) => draft.row.sourceUpdatedAt?.getTime() ?? Number.NaN);
  const valid = times.filter((time) => !Number.isNaN(time));
  return valid.length === 0 ? null : new Date(Math.max(...valid));
}

/**
 * Runs `indiana:people`. A failed completeness gate loads who parsed, deactivates nobody, and ends
 * the step `failed` (OPENSTATES_ROSTER_INCOMPLETE) without stopping the command; a quota stop ends
 * it `stopped`. Other errors finish the run `failed` and propagate.
 */
export async function runPeopleStep(context: StepContext): Promise<PeopleStepResult> {
  const { dependencies } = context;
  const scope = INDIANA_INGEST_SCOPES.people;
  const runId = await beginStepRun(context, scope, null);
  let counts: IndianaPeopleRunCounts = EMPTY_PEOPLE_COUNTS;
  const progress: RosterProgress = { fetched: 0, skipped: 0, failed: 0 };
  try {
    const roster = await fetchCurrentRoster(context, progress);
    const minimum = dependencies.minimumRosterSize ?? MINIMUM_CURRENT_ROSTER_SIZE;
    const expected = roster.totalItems - roster.skipped;
    const complete = roster.drafts.length === expected && roster.drafts.length >= minimum;
    counts = {
      ...counts,
      fetched: roster.fetched,
      skipped: roster.skipped,
      failed: roster.failed,
      apiRequests: dependencies.requestMeter.stepRequests(),
      // Every failed person failed its schema (M1-08 S2: failedByKind sums to failed).
      ...optionalRunCounts({
        failureKinds: Array.from({ length: roster.failed }, () => PERSON_SCHEMA_FAILURE_KIND),
        // M2-18 U2: refused source URLs (each already logged as a mapping issue).
        rejectedUrls: roster.drafts.reduce(
          (total, draft) =>
            total + draft.issues.filter((issue) => issue.kind === 'rejected-url').length,
          0,
        ),
      }),
    };
    if (!context.dryRun) {
      throwIfStepLockLost(context);
      const window = await readObservationWindow(dependencies.db, nowOf(context));
      const { existingSlugBySourceId, takenSlugs } = await readLegislatorSlugs(dependencies.db);
      const outcome = await loadPeople(dependencies.db, {
        drafts: roster.drafts,
        slugs: assignLegislatorSlugs(roster.drafts, existingSlugBySourceId, takenSlugs),
        window,
        mode: 'current',
        deactivateMissing: complete,
        lockLost: context.lockLost,
      });
      const termsClosed = Object.values(outcome.termsClosed).reduce((sum, value) => sum + value, 0);
      counts = {
        ...counts,
        inserted: outcome.inserted,
        updated: outcome.updated,
        unchanged: outcome.unchanged,
        restored: outcome.restored,
        termsOpened: Object.values(outcome.termsOpened).reduce((sum, value) => sum + value, 0),
        termsClosed,
        termsClosedAtElection: outcome.termsClosed['general-election'],
        termsRestored: outcome.termsRestored,
        deactivated: outcome.deactivated,
        seatsUnresolved: outcome.seatsUnresolved,
      };
      dependencies.logger.info(
        { termsOpened: outcome.termsOpened, termsClosed: outcome.termsClosed, window },
        'Indiana people loaded',
      );
    }
    // M1-16: a lock lost during the load fails the row (not the roster-incomplete outcome) and moves no watermark.
    throwIfStepLockLost(context);
    if (!complete) {
      const error = new OpenStatesRosterIncompleteError({
        received: roster.drafts.length,
        totalItems: roster.totalItems,
        minimum,
      });
      dependencies.logger.warn({ err: error }, 'Indiana roster incomplete; nobody deactivated');
      await finishStepRun(context, runId, {
        status: 'failed',
        counts,
        watermark: null,
        error: describeErrorForRun(error),
      });
      return {
        report: {
          scope,
          runId,
          status: 'failed',
          counts,
          watermark: null,
          error: describeErrorForRun(error),
        },
        stop: null,
        roster: roster.drafts,
      };
    }
    const watermark = latestUpdatedAt(roster.drafts);
    await finishStepRun(context, runId, { status: 'succeeded', counts, watermark, error: null });
    return {
      report: {
        scope,
        runId,
        status: 'succeeded',
        counts,
        watermark: watermark?.toISOString() ?? null,
        error: null,
      },
      stop: null,
      roster: roster.drafts,
    };
  } catch (error) {
    const stop = classifyIngestStop(error);
    // M1-16: a step stopped mid-roster (a lost run lock, a quota stop) keeps what it had fetched;
    // once the roster is complete, `counts` already carries it.
    const stoppedCounts: IndianaPeopleRunCounts = {
      ...counts,
      ...(counts === EMPTY_PEOPLE_COUNTS ? rosterProgressCounts(progress) : {}),
      apiRequests: dependencies.requestMeter.stepRequests(),
    };
    const message =
      stop === null ? describeErrorForRun(error) : describeQuotaStop(stop, dependencies.budget);
    await finishStepRun(context, runId, {
      status: 'failed',
      counts: stoppedCounts,
      watermark: null,
      error: message,
    });
    if (stop === null) {
      throw error;
    }
    return {
      report: {
        scope,
        runId,
        status: 'stopped',
        counts: stoppedCounts,
        watermark: null,
        error: message,
      },
      stop,
      roster: [],
    };
  }
}
