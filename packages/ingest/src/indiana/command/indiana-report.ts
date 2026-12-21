/**
 * The `ingest indiana` run report (design §3.12): per-step counts as stored in `ingest_runs`, the
 * budget, the quota stop, unresolved voter names and failures; rendered for humans on stderr.
 */
import type { IngestRunCounts } from '@just-us/db';
import type { IndianaExitCode } from '../constants.js';
import type { UnresolvedNameCount } from '../load/reresolve-unresolved.js';
import type { BillMappingFailure } from '../map/mapping-issues.js';
import type { DailyBudgetPlan, IngestStop } from './daily-budget.js';
import type { BillSyncMode } from './indiana-options.js';

/** `ingest_runs.counts` of `indiana:sessions`. */
export interface IndianaSessionsRunCounts extends IngestRunCounts {
  readonly fetched: number;
  readonly inserted: number;
  readonly updated: number;
  readonly unchanged: number;
  readonly restored: number;
  readonly removed: number;
  readonly apiRequests: number;
}

/** `ingest_runs.counts` of `indiana:people`. */
export interface IndianaPeopleRunCounts extends IngestRunCounts {
  readonly fetched: number;
  readonly inserted: number;
  readonly updated: number;
  readonly unchanged: number;
  /** Legislators restored in place (a restored term counts once, in `termsRestored`). */
  readonly restored: number;
  readonly removed: number;
  /** Executive and other non-chamber roles. */
  readonly skipped: number;
  /** Records that failed their schema. */
  readonly failed: number;
  readonly apiRequests: number;
  readonly termsOpened: number;
  readonly termsClosed: number;
  readonly termsClosedAtElection: number;
  readonly termsRestored: number;
  readonly deactivated: number;
  readonly seatsUnresolved: number;
  /** `{ 'record-schema': failed }` when a person failed its schema (S2); absent when 0. */
  readonly failedByKind?: Readonly<Record<string, number>>;
  /** M2-18 U2. Source URLs refused and nulled or dropped; absent when 0. */
  readonly rejectedUrls?: number;
}

/** `ingest_runs.counts` of `indiana:bills:{session}`. */
export interface IndianaBillsRunCounts extends IngestRunCounts {
  readonly fetched: number;
  readonly inserted: number;
  readonly updated: number;
  readonly unchanged: number;
  /** Child rows, votes and positions restored in place. */
  readonly restored: number;
  /** Child rows, votes and positions marked removed. */
  readonly removed: number;
  /** Bulk bills the API refreshed after the snapshot (database-newer). */
  readonly skipped: number;
  readonly failed: number;
  /** Bills seen twice in one run (paging drift, or both incremental streams). */
  readonly duplicatesInRun: number;
  readonly apiRequests: number;
  readonly votesInserted: number;
  readonly votesChanged: number;
  readonly votesUnchanged: number;
  readonly votesRestored: number;
  readonly votesRemoved: number;
  /** Session-wide after re-resolution (mapping-level in a dry run). */
  readonly positionsUnresolved: number;
  readonly sponsorshipsUnresolved: number;
  readonly voteKeyFallbacks: number;
  readonly motionKindOther: number;
  /** Motion kinds read from the bill action citing the roll call. */
  readonly motionKindFromAction: number;
  readonly voteCountMismatches: number;
  readonly peopleHydrated: number;
  readonly positionsReresolved: number;
  readonly sponsorshipsReresolved: number;
  /** Person ids several stored legislators claim: dropped from the voter directory, logged. */
  readonly personIdConflicts: number;
  /** M2-11. Bills whose first LSA digest row was written. */
  readonly digestsInserted: number;
  /** M2-11. A new digest row replaced the current one, or an earlier row became current again. */
  readonly digestsSuperseded: number;
  /** M2-11. The current lsa row already matched the source digest; nothing written. */
  readonly digestsUnchanged: number;
  /** M2-11. The source no longer has a digest; the current row is now non-current. */
  readonly digestsRetired: number;
  /** M2-11. No digest upstream ('None', blank or no abstract) and nothing was current. */
  readonly digestsAbsent: number;
  /**
   * M2-11. A digest not attached: no live version, a non-lsa row holds the slot, ambiguous, or no
   * Digest abstract while the source had an abstract under another note (logged at warn).
   */
  readonly digestsUnattached: number;
  /**
   * M2-14. Positions in this run's loaded bills re-attributed by the chamber rule (mapping-level:
   * re-reported on every run while upstream stays wrong).
   */
  readonly positionsChamberCorrected: number;
  /**
   * M2-14. Positions whose upstream id the chamber rule rejected and whose printed name named no
   * seated member: left unresolved.
   */
  readonly positionsChamberUnattributed: number;
  /** Votes restored under a different bill (P6); absent when 0. */
  readonly votesMoved?: number;
  /** M2-18 U1. Bills whose latest action the in-transaction recompute corrected; absent when 0. */
  readonly latestActionsCorrected?: number;
  /** M2-18 U2. Source URLs refused and nulled or dropped; absent when 0. */
  readonly rejectedUrls?: number;
  /** `{ [BillFailureKind]: n }`, summing to `failed`; absent when nothing failed (S2). */
  readonly failedByKind?: Readonly<Record<string, number>>;
  /** Failed bills whose watermark hold passed the 7-day cap (P1); absent when 0. */
  readonly holdsExpired?: number;
  /** M1-12. ISO instant of the oldest of those holds; present exactly with holdsExpired. */
  readonly holdsExpiredOldestAt?: string;
  /** M1-12 §12. The expired holds by Open States bill id, for QA's record. */
  readonly expiredHolds?: readonly { readonly key: string; readonly at: string }[];
  /** M1-12 §12. On an incremental or `--bill` run: the bills it loaded. */
  readonly retriedKeys?: readonly string[];
}

/** Status of one step. */
export type StepStatus = 'succeeded' | 'failed' | 'stopped' | 'skipped';

/** One step's outcome. */
export interface StepReport<Counts extends IngestRunCounts> {
  readonly scope: string;
  /** null in a dry run (nothing written) or when the step never started. */
  readonly runId: string | null;
  readonly status: StepStatus;
  readonly counts: Counts;
  readonly watermark: string | null;
  readonly error: string | null;
}

/** A motion text that mapped to 'other', with how often. */
export interface MotionTextCount {
  readonly text: string;
  readonly count: number;
}

/** Everything a run reports. */
export interface IndianaIngestReport {
  readonly session: string | null;
  readonly mode: BillSyncMode['kind'] | null;
  readonly dryRun: boolean;
  readonly sessions: StepReport<IndianaSessionsRunCounts>;
  readonly people: StepReport<IndianaPeopleRunCounts>;
  readonly bills: StepReport<IndianaBillsRunCounts>;
  readonly stop: IngestStop | null;
  readonly budget: DailyBudgetPlan & { readonly usedThisRun: number };
  /** Top 20, session-wide (mapping-level in a dry run). */
  readonly unresolvedVoterNames: readonly UnresolvedNameCount[];
  /** Top 20 motion texts mapped to 'other'. */
  readonly otherMotionTexts: readonly MotionTextCount[];
  /** First 20; all are logged. */
  readonly failures: readonly BillMappingFailure[];
  /** Referenced former-member ids a dry run would have hydrated. */
  readonly wouldHydratePersonIds: number;
  /** jurisdiction.latest_bill_update: the upstream freshness signal. */
  readonly upstreamLatestBillUpdate: string | null;
  readonly exitCode: IndianaExitCode;
}

/** Zero `indiana:sessions` counts, used before the step starts or when it is skipped. */
export const EMPTY_SESSIONS_COUNTS: IndianaSessionsRunCounts = {
  fetched: 0,
  inserted: 0,
  updated: 0,
  unchanged: 0,
  restored: 0,
  removed: 0,
  apiRequests: 0,
};
/** Zero `indiana:people` counts, used before the step starts or when it is skipped. */
export const EMPTY_PEOPLE_COUNTS: IndianaPeopleRunCounts = {
  fetched: 0,
  inserted: 0,
  updated: 0,
  unchanged: 0,
  restored: 0,
  removed: 0,
  skipped: 0,
  failed: 0,
  apiRequests: 0,
  termsOpened: 0,
  termsClosed: 0,
  termsClosedAtElection: 0,
  termsRestored: 0,
  deactivated: 0,
  seatsUnresolved: 0,
};
/** Zero `indiana:bills:{session}` counts, used before the step starts or when it is skipped. */
export const EMPTY_BILLS_COUNTS: IndianaBillsRunCounts = {
  fetched: 0,
  inserted: 0,
  updated: 0,
  unchanged: 0,
  restored: 0,
  removed: 0,
  skipped: 0,
  failed: 0,
  duplicatesInRun: 0,
  apiRequests: 0,
  votesInserted: 0,
  votesChanged: 0,
  votesUnchanged: 0,
  votesRestored: 0,
  votesRemoved: 0,
  positionsUnresolved: 0,
  sponsorshipsUnresolved: 0,
  voteKeyFallbacks: 0,
  motionKindOther: 0,
  motionKindFromAction: 0,
  voteCountMismatches: 0,
  peopleHydrated: 0,
  positionsReresolved: 0,
  sponsorshipsReresolved: 0,
  personIdConflicts: 0,
  digestsInserted: 0,
  digestsSuperseded: 0,
  digestsUnchanged: 0,
  digestsRetired: 0,
  digestsAbsent: 0,
  digestsUnattached: 0,
  positionsChamberCorrected: 0,
  positionsChamberUnattributed: 0,
};

/** A step that did not run. */
export function skippedStep<Counts extends IngestRunCounts>(
  scope: string,
  counts: Counts,
): StepReport<Counts> {
  return { scope, runId: null, status: 'skipped', counts, watermark: null, error: null };
}

function describeCounts(counts: IngestRunCounts): string {
  return Object.entries(counts)
    .filter(([, value]) => typeof value === 'number' && value !== 0)
    .map(([key, value]) => `${key} ${String(value)}`)
    .join(', ');
}

function describeStep(label: string, step: StepReport<IngestRunCounts>): string {
  const counts = describeCounts(step.counts);
  const watermark = step.watermark === null ? '' : `; watermark ${step.watermark}`;
  const error = step.error === null ? '' : `\n    ${step.error}`;
  return `  ${label.padEnd(9)} ${step.status.padEnd(9)} ${step.scope}${counts === '' ? '' : `: ${counts}`}${watermark}${error}`;
}

/** The human summary printed on stderr (console.error is allowed in CLIs). */
export function renderIndianaIngestReport(report: IndianaIngestReport): string {
  const lines = [
    `ingest indiana${report.dryRun ? ' (dry run: nothing written)' : ''}: session ${report.session ?? '(none)'}, mode ${report.mode ?? '(none)'}, exit ${report.exitCode}`,
    describeStep('sessions', report.sessions),
    describeStep('people', report.people),
    describeStep('bills', report.bills),
    `  budget    ${report.budget.usedThisRun} Open States requests this run; ${report.budget.usedBeforeRun} earlier today of ${report.budget.limit}; resets ${report.budget.resetsAt}`,
  ];
  if (report.upstreamLatestBillUpdate !== null) {
    lines.push(`  upstream  latest_bill_update ${report.upstreamLatestBillUpdate}`);
  }
  if (report.stop !== null) {
    lines.push(
      report.stop.kind === 'client-daily-budget'
        ? `  STOPPED   daily request budget used up; run again after ${report.stop.resetsAt} (exit 75)`
        : `  STOPPED   Open States still answered 429 on ${report.stop.endpoint} after a minute's wait: the daily quota is probably spent (or another process uses the key); run again after ${report.budget.resetsAt} (exit 75)`,
    );
  }
  if (report.wouldHydratePersonIds > 0) {
    lines.push(`  hydrate   ${report.wouldHydratePersonIds} former members would be fetched by id`);
  }
  if (report.unresolvedVoterNames.length > 0) {
    lines.push(
      `  unresolved voters: ${report.unresolvedVoterNames
        .map((name) => `${name.name} (${name.chamber}) ×${name.count}`)
        .join(', ')}`,
    );
  }
  if (report.otherMotionTexts.length > 0) {
    lines.push(
      `  motion kind 'other': ${report.otherMotionTexts
        .map((motion) => `"${motion.text}" ×${motion.count}`)
        .join(', ')}`,
    );
  }
  for (const failure of report.failures) {
    lines.push(
      `  failed    ${failure.identifier ?? failure.openstatesBillId ?? '(unknown bill)'}: ${failure.kind}: ${failure.message}`,
    );
  }
  return lines.join('\n');
}
