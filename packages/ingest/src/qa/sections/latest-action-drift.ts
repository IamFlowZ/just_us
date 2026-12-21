/**
 * LATEST-ACTION DRIFT (M2-18 U1): per bill source, bills whose `latest_action_*` differs from their
 * newest live action under that source's rule. The same SQL as the loaders' re-check and the
 * `repair-latest-actions` command; bills without live actions (partial federal bills) are skipped.
 */
import { type DatabaseExecutor, readLatestActionDrift } from '@just-us/db';
import {
  BILL_SOURCES,
  LATEST_ACTION_TIE_BREAK_BY_SOURCE,
} from '../../common/latest-action-rule.js';
import type { QaLatestActionDrift } from '../qa-report.js';

/** How many drifted slugs each source names. */
export const LATEST_ACTION_DRIFT_EXAMPLE_LIMIT = 5;

/** One entry per bill source, in BILL_SOURCES order. */
export async function readLatestActionDriftSection(
  executor: DatabaseExecutor,
): Promise<readonly QaLatestActionDrift[]> {
  const entries: QaLatestActionDrift[] = [];
  for (const source of BILL_SOURCES) {
    const drift = await readLatestActionDrift(executor, {
      tieBreak: LATEST_ACTION_TIE_BREAK_BY_SOURCE[source],
      scope: { kind: 'source', source },
      exampleLimit: LATEST_ACTION_DRIFT_EXAMPLE_LIMIT,
    });
    entries.push({ source, ...drift });
  }
  return entries;
}
