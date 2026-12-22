/**
 * The members step (`federal:members:{c}`, current congress only): a full sync of the state's
 * delegation every run (1 list + 1 detail per member), then deactivation of anyone who left.
 */

import { SourceDataError } from '../../common/errors.js';
import type { ItemResult } from '../../common/item-results.js';
import { logRejectedUrls } from '../../common/rejected-url.js';
import { throwIfRunLockLost } from '../../common/run-lock-signal.js';
import { TRACKED_STATE_CODE } from '../../common/tracked-state.js';
import { easternCalendarDate } from '../eastern-time.js';
import { FEDERAL_SOURCE, type FederalIngestOptions, membersScope } from '../federal-options.js';
import { mapMember } from '../mappers/member-mapper.js';
import {
  type FederalDependencies,
  loadedOutcome,
  processItem,
  runStep,
  type StepExecution,
  type StepReport,
} from './step-runner.js';

/** Indiana's delegation: 9 House districts and 2 senators. */
export const EXPECTED_DELEGATION_SIZE = 11;

async function executeMembersStep(
  deps: FederalDependencies,
  options: FederalIngestOptions,
): Promise<StepExecution> {
  const results: ItemResult[] = [];
  const seen: Date[] = [];
  const now = new Date(deps.clock.now());
  try {
    await deps.writer.ensureCongressSession(options.congress);
    const listed = await deps.congressGov.listStateMembers(options.congress, TRACKED_STATE_CODE);
    const bioguideIds = [...new Set(listed.items.map((member) => member.bioguideId))].toSorted();
    if (bioguideIds.length === 0) {
      // Deactivation treats absence as departure; an empty list (an outage, or a new congress not
      // populated yet) must not end every member's term.
      throw new SourceDataError({
        source: 'congress.gov',
        entity: 'member',
        key: `${options.congress}/${TRACKED_STATE_CODE}`,
        problem: 'the current-member list is empty; nobody is deactivated',
      });
    }
    if (bioguideIds.length !== EXPECTED_DELEGATION_SIZE) {
      deps.logger.warn(
        { listed: bioguideIds.length, expected: EXPECTED_DELEGATION_SIZE },
        'the delegation list is not the expected size (vacancies are legitimate)',
      );
    }
    seen.push(...listed.items.map((member) => new Date(member.updateDate)));
    for (const bioguideId of bioguideIds) {
      results.push(
        await processItem({
          key: bioguideId,
          previous: results,
          holdWatermarkAt: null,
          logger: deps.logger,
          lockLost: deps.lockLost,
          run: async () => {
            const detail = await deps.congressGov.getMember(bioguideId);
            const mapped = mapMember(detail.value, {
              congress: options.congress,
              stateCode: TRACKED_STATE_CODE,
            });
            logRejectedUrls(deps.logger, bioguideId, mapped.rejectedUrls);
            const loaded = await deps.writer.loadMember(mapped);
            return loadedOutcome(loaded, {
              seenUpdate: new Date(detail.value.updateDate),
              rejectedUrls: mapped.rejectedUrls.length,
            });
          },
        }),
      );
    }
    // M1-16: a run that lost its lock after the last member deactivates nobody (as loadPeople).
    throwIfRunLockLost(deps.lockLost);
    // Every listed member counts as present, even one whose detail failed: a failed fetch never deactivates anyone.
    const deactivation = await deps.writer.deactivateMissingMembers({
      presentBioguideIds: new Set(bioguideIds),
      detectedOn: easternCalendarDate(now),
    });
    if (deactivation.approximatedDepartures.length > 0) {
      deps.logger.warn(
        { bioguideIds: deactivation.approximatedDepartures },
        'members left mid-congress; their terms end the day before detection (the API gives no departure date)',
      );
    }
    return {
      results,
      fetched: bioguideIds.length,
      seen,
      deactivated: deactivation.deactivatedCount,
    };
  } catch (error) {
    return { results, fetched: results.length, seen, stepError: error };
  }
}

/** Runs the members step. `--since` is ignored (members are always fully listed). */
export async function runMembersStep(
  deps: FederalDependencies,
  options: FederalIngestOptions,
): Promise<StepReport> {
  const scope = membersScope(options.congress);
  if (options.explicitSince !== undefined) {
    deps.logger.info(
      { scope },
      '--since does not apply to members: the delegation is always fully listed',
    );
  }
  const previousWatermark = await deps.runs.lastSuccessfulWatermark(FEDERAL_SOURCE, scope);
  return runStep(
    {
      runs: deps.runs,
      logger: deps.logger,
      clock: deps.clock,
      quota: deps.congressGov.rateLimitStatus,
      lockLost: deps.lockLost,
    },
    {
      scope,
      since: undefined,
      previousWatermark,
      execute: () => executeMembersStep(deps, options),
    },
  );
}
