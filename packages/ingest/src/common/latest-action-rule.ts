/**
 * Which same-day action is a bill's latest, per source (M2-18 U1). The rule itself
 * (`selectLatestAction`, `recomputeLatestActions`) lives in `@just-us/db`; this is the source
 * knowledge it needs.
 */
import type { LatestActionTieBreak, SourceSystem } from '@just-us/db';

/**
 * Per source, which same-day action is newest (research Q1, verified on dev):
 * - openstates: `sequence` is the upstream `order`; within a day the later order is newer.
 * - congress_gov: `sequence` is the /actions list position, newest first; within a day the LOWER
 *   sequence is newer. This reproduces the API's own `latestAction` on all 2,993 dev bills.
 */
export const LATEST_ACTION_TIE_BREAK_BY_SOURCE = {
  openstates: 'highest-sequence',
  congress_gov: 'lowest-sequence',
} as const satisfies Readonly<Partial<Record<SourceSystem, LatestActionTieBreak>>>;

/** The sources that write bills. */
export type BillSource = keyof typeof LATEST_ACTION_TIE_BREAK_BY_SOURCE;

/** Every bill source, in the order the repair command and the QA check visit them. */
export const BILL_SOURCES = ['openstates', 'congress_gov'] as const satisfies readonly BillSource[];
