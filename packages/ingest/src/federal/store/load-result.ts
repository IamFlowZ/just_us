/** What one item's load did. */
import type { RootWriteOutcome } from '../../common/item-results.js';

/** The item's outcome plus the soft-delete transitions its child writes made. */
export interface LoadResult {
  readonly outcome: RootWriteOutcome;
  /** Child rows (and terms) marked removed. */
  readonly removed: number;
  /** Child rows (and terms) restored. */
  readonly restored: number;
}

/** A load that wrote nothing. */
export const UNCHANGED_LOAD: LoadResult = Object.freeze({
  outcome: 'unchanged',
  removed: 0,
  restored: 0,
});
