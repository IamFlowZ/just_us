/**
 * M1-16: the run lock's AbortSignal at item boundaries. `withTryAdvisoryLock` aborts the signal with
 * IngestRunLockLostError when the connection holding the run lock dies; every ingest step checks it
 * before its next item, so a run that lost its lock stops writing at once and its in-flight
 * `ingest_runs` row is finished `failed` with INGEST_RUN_LOCK_LOST instead of `succeeded`.
 */

/**
 * Throws the signal's reason (IngestRunLockLostError from `withTryAdvisoryLock`) once the run lock is
 * lost; a no-op without a signal (a dry run takes no lock) or while the lock is held. Call it before
 * each item's work, never inside an item's own error isolation, so the loss ends the step.
 */
export function throwIfRunLockLost(lockLost: AbortSignal | undefined): void {
  if (lockLost?.aborted === true) {
    throw lockLost.reason;
  }
}
