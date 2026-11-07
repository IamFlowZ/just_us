/**
 * QA's record of expired watermark holds (M1-12 AC10). M1-08 P1 caps a hold at seven days; once it
 * expires, the default window moves past the failed item and no longer retries it, and the next
 * clean run used to hide the failure although nothing fixed it. Pure.
 */
import type { RunStatus } from '@just-us/db';

/** The fields of a run the record needs (QaRunRow's subset, counts already read). */
export interface ExpiredHoldRun {
  readonly status: RunStatus;
  /** ISO. */
  readonly startedAt: string;
  /** ISO; null = a full pass. */
  readonly since: string | null;
  readonly holdsExpired: number;
  /** ISO; null when none expired, or for a row written before M1-12. */
  readonly holdsExpiredOldestAt: string | null;
}

/** Whether `later` re-covers the expired holds of `run`: it retried their items. */
function reCovers(later: ExpiredHoldRun, run: ExpiredHoldRun): boolean {
  if (later.status !== 'succeeded' || Date.parse(later.startedAt) <= Date.parse(run.startedAt)) {
    return false;
  }
  if (later.since === null) {
    return true;
  }
  return (
    run.holdsExpiredOldestAt !== null &&
    Date.parse(later.since) <= Date.parse(run.holdsExpiredOldestAt)
  );
}

/**
 * A run's expired holds stay on record until a LATER run of the same scope that SUCCEEDED either
 * is a full pass (`since` null) or started with `since` at or before the run's
 * holdsExpiredOldestAt. Its window then covers the held items again: they were retried, and a
 * renewed failure would raise a fresh hold. A row without the instant (written before M1-12) is
 * cleared only by a full pass. Returns Σ holdsExpired and the minimum instant over the runs still
 * on record.
 */
export function unresolvedExpiredHolds(runs: readonly ExpiredHoldRun[]): {
  readonly count: number;
  readonly oldestAt: string | null;
} {
  const onRecord = runs.filter(
    (run) => run.holdsExpired > 0 && !runs.some((later) => reCovers(later, run)),
  );
  const oldestAt = onRecord.reduce<string | null>((oldest, run) => {
    const at = run.holdsExpiredOldestAt;
    return at !== null && (oldest === null || Date.parse(at) < Date.parse(oldest)) ? at : oldest;
  }, null);
  return {
    count: onRecord.reduce((total, run) => total + run.holdsExpired, 0),
    oldestAt,
  };
}
