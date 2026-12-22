import type { IngestRunCounts } from '@just-us/db';
import { serializeError } from '@just-us/shared';
import { describeErrorForRun } from '../common/errors.js';
import { optionalRunCounts, RECORDED_FAILURE_KINDS } from '../common/failure-kinds.js';
import { throwIfRunLockLost } from '../common/run-lock-signal.js';
import { notFoundError } from '../federal/senate/senate-gov-client.js';
import type { SenateVotesDependencies } from '../federal/senate/senate-votes-dependencies.js';
import type { StepReport } from '../federal/steps/step-runner.js';
import { mapLegislatorIdentifiers } from './map-legislator-identifiers.js';
import { planIdentifierWrites } from './plan-identifier-writes.js';

/** cvc_member_data.xml (senate.gov) is the primary source, so its runs are filed under senate_gov. */
export const CROSSWALK_SOURCE = 'senate_gov' as const;
/** ingest_runs.scope of the crosswalk. */
export const CROSSWALK_SCOPE = 'federal:identifiers' as const;

/** ingest_runs.counts of a crosswalk run. */
export interface CrosswalkRunCounts extends IngestRunCounts {
  /** Source records read: cvc senators + congress-legislators records. */
  readonly fetched: number;
  /** legislator_identifiers rows. */
  readonly inserted: number;
  readonly updated: number;
  readonly unchanged: number;
  /** Always 0: legislator_identifiers is not removable. */
  readonly restored: number;
  /** Always 0: the crosswalk never removes an identifier. */
  readonly removed: number;
  /** Our legislators found in neither file. */
  readonly skipped: number;
  /** (scheme, value) pairs held by another legislator: planned around, not written. */
  readonly failed: number;
  /** `{ 'identifier-conflict': failed }` when there are conflicts (M1-08 S2). */
  readonly failedByKind?: Readonly<Record<string, number>>;
}

/** What the crosswalk needs from the Senate dependencies. */
export type CrosswalkDependencies = Pick<
  SenateVotesDependencies,
  | 'senateGov'
  | 'congressLegislators'
  | 'federalReader'
  | 'reader'
  | 'writer'
  | 'runs'
  | 'logger'
  | 'lockLost'
>;

const ZERO_CROSSWALK_COUNTS: CrosswalkRunCounts = {
  fetched: 0,
  inserted: 0,
  updated: 0,
  unchanged: 0,
  restored: 0,
  removed: 0,
  skipped: 0,
  failed: 0,
};

/**
 * The LIS ↔ bioguide crosswalk (design §4.5): fetch cvc_member_data.xml (primary) and
 * legislators-current.json (secondary), map identifiers for the federal legislators that already
 * exist (M1-04's members step creates them; the crosswalk never creates people), plan around
 * conflicts, write through upsertByNaturalKey in one transaction, and record one ingest_runs row
 * (senate_gov, 'federal:identifiers', no watermark: there is no incremental mode).
 *
 * Ordering: run after M1-04's members step. `runSenateVotesStep` runs it before the session run
 * so positions resolve against fresh identifiers; the relink step makes the result independent of
 * ingest order anyway.
 *
 * Any failure (a missing or malformed file, a SourceDataError, a database error) finishes the row
 * `failed` and returns a failed report; it throws only when the ingest_runs row itself cannot be
 * written.
 */
export async function runLegislatorCrosswalk(
  deps: CrosswalkDependencies,
): Promise<StepReport<CrosswalkRunCounts>> {
  await deps.runs.abandonStaleRuns(CROSSWALK_SOURCE, { scope: CROSSWALK_SCOPE });
  const runId = await deps.runs.start({
    source: CROSSWALK_SOURCE,
    scope: CROSSWALK_SCOPE,
    since: undefined,
  });
  const logger = deps.logger.child({ scope: CROSSWALK_SCOPE });
  // M1-16: what the failed row records; the real counts once the write has happened.
  let countsSoFar: CrosswalkRunCounts = ZERO_CROSSWALK_COUNTS;
  try {
    const cvc = await deps.senateGov.getCvcMemberData();
    if (cvc.kind === 'not-found') {
      throw notFoundError(cvc);
    }
    const currentLegislators = await deps.congressLegislators.getCurrentLegislators();
    const legislatorIdsByBioguide = await deps.federalReader.legislatorIdsByBioguide();
    if (legislatorIdsByBioguide.size === 0) {
      logger.warn(
        'No federal legislators exist yet, so no identifiers can be linked: run `just ingest federal --only members` first',
      );
    }
    const mapping = mapLegislatorIdentifiers({
      legislatorIdsByBioguide,
      cvcSenators: cvc.document,
      currentLegislators,
    });
    const existing = await deps.reader.loadExistingIdentifiers(
      [...legislatorIdsByBioguide.values()],
      mapping.desired,
    );
    const plan = planIdentifierWrites(mapping.desired, existing);
    // M1-16: a lock lost during the fetches stops before the write.
    throwIfRunLockLost(deps.lockLost);
    const applied = await deps.writer.applyIdentifierPlan(plan);

    for (const conflict of plan.conflicts) {
      logger.warn(
        {
          scheme: conflict.desired.scheme,
          value: conflict.desired.value,
          legislatorId: conflict.desired.legislatorId,
          heldByLegislatorId: conflict.heldByLegislatorId,
        },
        'Identifier already belongs to another legislator; not written',
      );
    }
    for (const disagreement of mapping.lisDisagreements) {
      logger.warn(
        { ...disagreement },
        'cvc_member_data.xml and congress-legislators disagree on the LIS id; cvc wins',
      );
    }
    if (mapping.legislatorsWithoutSourceRecord.length > 0) {
      logger.warn(
        { bioguideIds: mapping.legislatorsWithoutSourceRecord },
        'Legislators found in neither crosswalk file',
      );
    }
    const counts: CrosswalkRunCounts = {
      fetched: cvc.document.senators.senator.length + currentLegislators.length,
      inserted: applied.inserted,
      updated: applied.updated,
      unchanged: plan.unchanged + applied.unchanged,
      restored: applied.restored,
      removed: 0,
      skipped: mapping.legislatorsWithoutSourceRecord.length,
      failed: plan.conflicts.length,
      ...optionalRunCounts({
        failureKinds: plan.conflicts.map(() => RECORDED_FAILURE_KINDS.identifierConflict),
      }),
    };
    countsSoFar = counts;
    // A lock lost during the write fails the row, which keeps the counts of what was written.
    throwIfRunLockLost(deps.lockLost);
    await deps.runs.finish(runId, { status: 'succeeded', counts, watermark: null, error: null });
    logger.info({ counts }, 'Identifier crosswalk finished');
    return {
      scope: CROSSWALK_SCOPE,
      status: 'succeeded',
      since: undefined,
      counts,
      watermark: null,
      error: null,
    };
  } catch (error) {
    logger.error({ err: error }, 'Identifier crosswalk failed');
    await deps.runs.finish(runId, {
      status: 'failed',
      counts: countsSoFar,
      watermark: null,
      error: describeErrorForRun(error),
    });
    return {
      scope: CROSSWALK_SCOPE,
      status: 'failed',
      since: undefined,
      counts: countsSoFar,
      watermark: null,
      error: serializeError(error),
    };
  }
}
