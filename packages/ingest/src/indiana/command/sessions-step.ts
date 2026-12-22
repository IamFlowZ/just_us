/**
 * The sessions step (design §4.1): one jurisdiction request, one transaction. Its run row records
 * Open States' own `latest_bill_update` as `source_modified_at` (M1-08 S1), QA's upstream freshness.
 */

import type { Logger } from '@just-us/shared';
import { describeErrorForRun } from '../../common/errors.js';
import { parseOpenStatesInstant } from '../client/instants.js';
import { INDIANA_INGEST_SCOPES } from '../constants.js';
import { loadSessions } from '../load/load-sessions.js';
import { mapJurisdictionSessions, type SessionMapping } from '../map/map-sessions.js';
import { classifyIngestStop, type IngestStop } from './daily-budget.js';
import {
  EMPTY_SESSIONS_COUNTS,
  type IndianaSessionsRunCounts,
  type StepReport,
} from './indiana-report.js';
import {
  beginStepRun,
  describeQuotaStop,
  finishStepRun,
  type StepContext,
  throwIfStepLockLost,
} from './ingest-context.js';

/** What the sessions step returns; `mapping` is null only when it stopped on quota. */
export interface SessionsStepResult {
  readonly report: StepReport<IndianaSessionsRunCounts>;
  readonly mapping: SessionMapping | null;
  readonly upstreamLatestBillUpdate: string | null;
  readonly stop: IngestStop | null;
}

/**
 * `jurisdiction.latest_bill_update` as an instant for `source_modified_at`; an unparseable value is
 * null plus a warning (the freshness signal is lost for this run, nothing else).
 */
export function parseLatestBillUpdate(value: string, logger: Logger): Date | null {
  const parsed = parseOpenStatesInstant(value);
  if (!parsed.ok) {
    logger.warn(
      { latestBillUpdate: value, problem: parsed.error },
      'Open States latest_bill_update is not an instant; source_modified_at left null',
    );
    return null;
  }
  return new Date(parsed.value);
}

/** Runs `indiana:sessions`: sessions upserted with the derived active flag and bulk URLs in raw. */
export async function runSessionsStep(context: StepContext): Promise<SessionsStepResult> {
  const { dependencies } = context;
  const scope = INDIANA_INGEST_SCOPES.sessions;
  const runId = await beginStepRun(context, scope, null);
  try {
    const jurisdiction = await dependencies.openStates.getJurisdiction();
    const mapping = mapJurisdictionSessions(jurisdiction.value);
    for (const issue of mapping.issues) {
      dependencies.logger.warn({ issue }, 'Open States session mapping issue');
    }
    // M1-16: the one item is the session list's transaction; a lost run lock stops before it.
    throwIfStepLockLost(context);
    const loaded = context.dryRun ? null : await loadSessions(dependencies.db, mapping);
    const counts: IndianaSessionsRunCounts = {
      ...EMPTY_SESSIONS_COUNTS,
      fetched: mapping.rows.length,
      inserted: loaded?.inserted ?? 0,
      updated: loaded?.updated ?? 0,
      unchanged: loaded?.unchanged ?? 0,
      restored: loaded?.restored ?? 0,
      apiRequests: dependencies.requestMeter.stepRequests(),
    };
    // M1-16: a lock lost during the load fails the row instead of finishing it succeeded.
    throwIfStepLockLost(context);
    await finishStepRun(context, runId, {
      status: 'succeeded',
      counts,
      watermark: null,
      error: null,
      sourceModifiedAt: parseLatestBillUpdate(
        jurisdiction.value.latest_bill_update,
        dependencies.logger,
      ),
    });
    return {
      report: { scope, runId, status: 'succeeded', counts, watermark: null, error: null },
      mapping,
      upstreamLatestBillUpdate: jurisdiction.value.latest_bill_update,
      stop: null,
    };
  } catch (error) {
    const stop = classifyIngestStop(error);
    const counts: IndianaSessionsRunCounts = {
      ...EMPTY_SESSIONS_COUNTS,
      apiRequests: dependencies.requestMeter.stepRequests(),
    };
    const message =
      stop === null ? describeErrorForRun(error) : describeQuotaStop(stop, dependencies.budget);
    await finishStepRun(context, runId, {
      status: 'failed',
      counts,
      watermark: null,
      error: message,
    });
    if (stop === null) {
      throw error;
    }
    return {
      report: { scope, runId, status: 'stopped', counts, watermark: null, error: message },
      mapping: null,
      upstreamLatestBillUpdate: null,
      stop,
    };
  }
}
