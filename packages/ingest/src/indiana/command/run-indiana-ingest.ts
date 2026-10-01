/**
 * `ingest indiana` orchestration (design §4.0): bulk validation (before any request) → sessions →
 * target session → people → bills (+ hydration and re-resolution) → report and exit code.
 * Transactions are per step item (session list, legislator, bill); every started `ingest_runs`
 * row is finished on every exit path.
 */
import { legislativeSessions } from '@just-us/db';
import { and, eq } from 'drizzle-orm';
import {
  EXIT_CODES,
  INDIANA_INGEST_SCOPES,
  type IndianaExitCode,
  indianaBillsScope,
} from '../constants.js';
import {
  InvalidIngestOptionsError,
  OpenStatesBulkArchiveError,
  OpenStatesBulkArchiveStaleError,
  OpenStatesBulkFormatError,
  OpenStatesBulkSessionMismatchError,
  OpenStatesBulkSourceError,
  OpenStatesSessionNotFoundError,
} from '../errors.js';
import { runBillsStep, type TargetSession } from './bills-step.js';
import {
  assertBulkArchiveNotStale,
  type LoadedBulkArchive,
  loadBulkArchive,
} from './bulk-archive-source.js';
import type { IngestStop } from './daily-budget.js';
import { type IndianaIngestFlags, parseBulkSource } from './indiana-options.js';
import {
  EMPTY_BILLS_COUNTS,
  EMPTY_PEOPLE_COUNTS,
  EMPTY_SESSIONS_COUNTS,
  type IndianaIngestReport,
  type StepReport,
  skippedStep,
} from './indiana-report.js';
import {
  describeRunError,
  type IndianaIngestDependencies,
  type StepContext,
} from './ingest-context.js';
import { runPeopleStep } from './people-step.js';
import { runSessionsStep } from './sessions-step.js';

/** Stands in for a session id in a dry run whose session row was never written. */
const DRY_RUN_SESSION_ID = '00000000-0000-0000-0000-000000000000';

function isBulkInputError(error: unknown): boolean {
  return (
    error instanceof OpenStatesBulkSourceError ||
    error instanceof OpenStatesBulkArchiveError ||
    error instanceof OpenStatesBulkArchiveStaleError ||
    error instanceof OpenStatesBulkFormatError ||
    error instanceof OpenStatesBulkSessionMismatchError ||
    error instanceof InvalidIngestOptionsError
  );
}

function exitCodeOf(
  stop: IngestStop | null,
  steps: readonly StepReport<object>[],
): IndianaExitCode {
  if (stop !== null) {
    return EXIT_CODES.retryLater;
  }
  return steps.some((step) => step.status === 'failed') ? EXIT_CODES.failure : EXIT_CODES.success;
}

async function resolveTargetSession(
  context: StepContext,
  identifier: string,
  available: readonly string[],
): Promise<TargetSession> {
  if (!available.includes(identifier)) {
    throw new OpenStatesSessionNotFoundError(identifier, available);
  }
  const [row] = await context.dependencies.db
    .select({ id: legislativeSessions.id })
    .from(legislativeSessions)
    .where(
      and(eq(legislativeSessions.level, 'state'), eq(legislativeSessions.identifier, identifier)),
    );
  if (row === undefined) {
    if (context.dryRun) {
      return { identifier, id: DRY_RUN_SESSION_ID };
    }
    throw new Error(`Session ${identifier} was loaded but cannot be read back`);
  }
  return { identifier, id: row.id };
}

function budgetOf(dependencies: IndianaIngestDependencies): IndianaIngestReport['budget'] {
  return { ...dependencies.budget, usedThisRun: dependencies.requestMeter.totalRequests() };
}

/**
 * Runs the whole command and returns its report. Bulk input problems are reported (bills step
 * failed, exit 1) before any Open States request; a quota stop is reported with exit 75; any other
 * error propagates after the started run rows are finished.
 */
export async function runIndianaIngest(
  dependencies: IndianaIngestDependencies,
  flags: IndianaIngestFlags,
): Promise<IndianaIngestReport> {
  const context: StepContext = { dependencies, dryRun: flags.dryRun };
  const emptyReport = {
    dryRun: flags.dryRun,
    sessions: skippedStep(INDIANA_INGEST_SCOPES.sessions, EMPTY_SESSIONS_COUNTS),
    people: skippedStep(INDIANA_INGEST_SCOPES.people, EMPTY_PEOPLE_COUNTS),
    unresolvedVoterNames: [],
    otherMotionTexts: [],
    failures: [],
    wouldHydratePersonIds: 0,
    upstreamLatestBillUpdate: null,
  } as const;

  let bulk: LoadedBulkArchive | null = null;
  if (flags.fromBulk !== undefined) {
    try {
      const source = parseBulkSource(flags.fromBulk);
      if (!source.ok) {
        throw new InvalidIngestOptionsError([source.error]);
      }
      bulk = await loadBulkArchive(dependencies, source.value, flags.session);
      await assertBulkArchiveNotStale(dependencies.db, bulk.readme);
    } catch (error) {
      if (!isBulkInputError(error)) {
        throw error;
      }
      dependencies.logger.error({ err: error }, 'Bulk archive rejected before any request');
      const session = flags.session ?? bulk?.readme.session ?? null;
      return {
        ...emptyReport,
        session,
        mode: 'bulk',
        bills: {
          ...skippedStep(indianaBillsScope(session ?? '?'), EMPTY_BILLS_COUNTS),
          status: 'failed',
          error: describeRunError(error),
        },
        stop: null,
        budget: budgetOf(dependencies),
        exitCode: EXIT_CODES.failure,
      };
    }
  }

  const sessions = await runSessionsStep(context);
  if (sessions.mapping === null) {
    return {
      ...emptyReport,
      session: flags.session ?? null,
      mode: null,
      sessions: sessions.report,
      bills: skippedStep(indianaBillsScope(flags.session ?? '?'), EMPTY_BILLS_COUNTS),
      stop: sessions.stop,
      budget: budgetOf(dependencies),
      exitCode: exitCodeOf(sessions.stop, [sessions.report]),
    };
  }
  const identifier = flags.session ?? bulk?.readme.session ?? sessions.mapping.activeIdentifier;
  const session = await resolveTargetSession(
    context,
    identifier,
    sessions.mapping.rows.map((row) => row.identifier),
  );

  const people = await runPeopleStep(context);
  if (people.stop !== null) {
    return {
      ...emptyReport,
      session: identifier,
      mode: null,
      sessions: sessions.report,
      people: people.report,
      bills: skippedStep(indianaBillsScope(identifier), EMPTY_BILLS_COUNTS),
      stop: people.stop,
      budget: budgetOf(dependencies),
      upstreamLatestBillUpdate: sessions.upstreamLatestBillUpdate,
      exitCode: exitCodeOf(people.stop, [sessions.report, people.report]),
    };
  }

  const bills = await runBillsStep(context, { flags, session, bulk, roster: people.roster });
  return {
    session: identifier,
    mode: bills.mode.kind,
    dryRun: flags.dryRun,
    sessions: sessions.report,
    people: people.report,
    bills: bills.report,
    stop: bills.stop,
    budget: budgetOf(dependencies),
    unresolvedVoterNames: bills.unresolvedVoterNames,
    otherMotionTexts: bills.otherMotionTexts,
    failures: bills.failures,
    wouldHydratePersonIds: bills.wouldHydratePersonIds,
    upstreamLatestBillUpdate: sessions.upstreamLatestBillUpdate,
    exitCode: exitCodeOf(bills.stop, [sessions.report, people.report, bills.report]),
  };
}
