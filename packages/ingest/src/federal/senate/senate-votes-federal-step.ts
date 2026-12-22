/**
 * The production `SenateVotesStep` (M1-08 U1): the seam adapter between M1-04's `ingest federal`
 * votes step and M1-05's Senate runs.
 */
import type { IngestRunCounts } from '@just-us/db';
import type { EMPTY_FEDERAL_RUN_COUNTS, FederalRunCounts } from '../../common/item-results.js';
import type { SenateVotesStep } from '../senate-step.js';
import type { StepReport } from '../steps/step-runner.js';
import { createSenateVotesDependencies } from './senate-votes-dependencies.js';
import { runSenateVotesForCongress } from './senate-votes-step.js';

function readCounter(counts: IngestRunCounts, key: string): number {
  const value: unknown = Object.getOwnPropertyDescriptor(counts, key)?.value;
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

function readFailedByKind(counts: IngestRunCounts): Readonly<Record<string, number>> | undefined {
  const value: unknown = Object.getOwnPropertyDescriptor(counts, 'failedByKind')?.value;
  if (typeof value !== 'object' || value === null) {
    return undefined;
  }
  const entries = Object.entries(value).filter(
    (entry): entry is [string, number] => typeof entry[1] === 'number',
  );
  return entries.length === 0 ? undefined : Object.fromEntries(entries);
}

/**
 * Pure. Pads a Senate or crosswalk report's counts to `FederalRunCounts` (absent counters 0, so
 * `unresolved` and `billsCreated` carry over and `hydrated` and the like read 0); `relinked` stays in
 * `ingest_runs` only. Status, since, watermark, error, `failedByKind` and `holdsExpired` are kept.
 */
export function toFederalStepReport(
  report: StepReport<IngestRunCounts & { readonly failed: number }>,
): StepReport {
  const read = (key: keyof typeof EMPTY_FEDERAL_RUN_COUNTS): number =>
    readCounter(report.counts, key);
  const failedByKind = readFailedByKind(report.counts);
  const holdsExpired = readCounter(report.counts, 'holdsExpired');
  const counts: FederalRunCounts = {
    fetched: read('fetched'),
    inserted: read('inserted'),
    updated: read('updated'),
    unchanged: read('unchanged'),
    restored: read('restored'),
    removed: read('removed'),
    skipped: read('skipped'),
    failed: report.counts.failed,
    unresolved: read('unresolved'),
    hydrated: read('hydrated'),
    refreshed: read('refreshed'),
    fallback: read('fallback'),
    billsCreated: read('billsCreated'),
    deactivated: read('deactivated'),
    summariesDeferred: read('summariesDeferred'),
    ...(failedByKind === undefined ? {} : { failedByKind }),
    ...(holdsExpired > 0 ? { holdsExpired } : {}),
  };
  return {
    scope: report.scope,
    status: report.status,
    since: report.since,
    counts,
    watermark: report.watermark,
    error: report.error,
  };
}

/**
 * The production SenateVotesStep. Builds the Senate dependencies from the seam context
 * ({ db: database, http, logger: dependencies.logger, clock: dependencies.clock }, dryRun from
 * options), runs `runSenateVotesForCongress` with `explicitSince`, `maxVanishedVotes`,
 * `allowStaleMenu` and `refreshSenateSessions` (as `refresh`), and returns
 * [crosswalk, ...sessions] as federal reports. Runs inside `runFederalIngest`'s advisory lock (none
 * in a dry run).
 */
export const senateVotesStep: SenateVotesStep = async ({
  database,
  http,
  dependencies,
  options,
}) => {
  const deps = createSenateVotesDependencies(
    {
      db: database,
      http,
      logger: dependencies.logger,
      clock: dependencies.clock,
      lockLost: dependencies.lockLost,
    },
    { dryRun: options.dryRun },
  );
  const outcome = await runSenateVotesForCongress(deps, {
    congress: options.congress,
    since: options.explicitSince,
    maxVanishedVotesPerFullPass: options.maxVanishedVotes,
    allowStaleMenu: options.allowStaleMenu,
    refresh: options.refreshSenateSessions,
  });
  return { reports: [outcome.crosswalk, ...outcome.sessions].map(toFederalStepReport) };
};
