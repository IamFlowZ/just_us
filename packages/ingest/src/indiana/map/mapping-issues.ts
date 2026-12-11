/**
 * What can go wrong while mapping (design §3.7): non-fatal issues that are counted, and failures
 * that are fatal for one bill only (nothing of that bill is written this run, its previous state
 * stays, and the run continues).
 */

/** Non-fatal oddities, counted by kind in the run report. */
export const MAPPING_ISSUE_KINDS = [
  'unresolved-voter',
  'unresolved-sponsor',
  'unknown-vote-option',
  'vote-count-mismatch',
  'vote-key-fallback',
  'motion-kind-other',
  'unknown-vote-result',
  'unknown-sponsorship-role',
  'duplicate-vote-dropped',
  'duplicate-position-dropped',
  'duplicate-sponsorship-dropped',
  'version-key-fallback',
  'unrecognized-party',
  'unrecognized-session-classification',
  'unusable-district',
  /** Two different `Digest` abstracts on one bill: the stored digest is left as it is (M2-11). */
  'digest-ambiguous',
  /** An abstract whose note is not `Digest`: ignored (M2-11). */
  'abstract-not-digest',
] as const;
/** One of {@link MAPPING_ISSUE_KINDS}. */
export type MappingIssueKind = (typeof MAPPING_ISSUE_KINDS)[number];

/** One issue. `detail` carries ids and names only. */
export interface MappingIssue {
  readonly kind: MappingIssueKind;
  readonly detail: string;
}

/** Fatal for one bill: nothing of that bill is written this run. */
export const BILL_FAILURE_KINDS = [
  'record-schema',
  'bulk-reference',
  'bill-identifier',
  'origin-chamber',
  'action-date',
  'duplicate-action-order',
  'vote-chamber',
  'vote-start-date',
  'conflicting-duplicate-vote',
  'conflicting-duplicate-position',
  /** A unique violation, or a roll-call key live under another bill, rolled back this bill only. */
  'load-conflict',
] as const;
/** One of {@link BILL_FAILURE_KINDS}. */
export type BillFailureKind = (typeof BILL_FAILURE_KINDS)[number];

/** Why one bill was not loaded. */
export interface BillMappingFailure {
  readonly kind: BillFailureKind;
  readonly openstatesBillId: string | null;
  readonly identifier: string | null;
  readonly message: string;
}

/** Tallies issues by kind; every kind is present (0 when absent). */
export function countIssuesByKind(
  issues: readonly MappingIssue[],
): Readonly<Record<MappingIssueKind, number>> {
  const counts = Object.fromEntries(MAPPING_ISSUE_KINDS.map((kind) => [kind, 0])) as Record<
    MappingIssueKind,
    number
  >;
  for (const issue of issues) {
    counts[issue.kind] += 1;
  }
  return counts;
}
