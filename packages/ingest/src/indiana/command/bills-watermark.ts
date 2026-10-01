/**
 * The bills step's watermark (CLAUDE.md: the next run's default `--since` is the last successful
 * watermark minus a one-day overlap), folded as the federal step folds its own.
 */

/**
 * The latest instant seen, never below the previous watermark; then held at the oldest failed
 * bill's `updated_at`, even below the previous watermark, so the next default window covers that
 * bill again (without the hold, a failed bill is retried only within the one-day overlap). Pure.
 */
export function foldBillsWatermark(input: {
  readonly previous: Date | null;
  readonly seen: Date | null;
  readonly oldestFailedUpdatedAt: Date | null;
}): Date | null {
  const reached = [input.previous, input.seen].filter(
    (instant): instant is Date => instant !== null,
  );
  const base =
    reached.length === 0
      ? null
      : new Date(Math.max(...reached.map((instant) => instant.getTime())));
  const hold = input.oldestFailedUpdatedAt;
  if (hold === null) {
    return base;
  }
  return base === null || hold.getTime() < base.getTime() ? hold : base;
}
