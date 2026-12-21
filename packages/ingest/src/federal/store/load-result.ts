/** What one item's load did. */
import type { RootWriteOutcome } from '../../common/item-results.js';

/** The item's outcome plus the soft-delete transitions its child writes made. */
export interface LoadResult {
  readonly outcome: RootWriteOutcome;
  /** Child rows (and terms) marked removed. */
  readonly removed: number;
  /** Child rows (and terms) restored. */
  readonly restored: number;
  /**
   * M2-18 U1. The in-transaction recompute rewrote the bill's latest action: the mapper's rule and
   * the SQL rule disagreed. Absent in steady state.
   */
  readonly latestActionCorrected?: true;
}

/** A load that wrote nothing. */
export const UNCHANGED_LOAD: LoadResult = Object.freeze({
  outcome: 'unchanged',
  removed: 0,
  restored: 0,
});
