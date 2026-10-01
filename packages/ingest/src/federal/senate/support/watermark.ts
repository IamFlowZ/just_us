// TODO(M1-08): consolidate with common/ (M1-04's `runs/watermark.ts`).

/** The CLAUDE.md ingestion rule: the default `--since` is the last watermark minus one day. */
export const WATERMARK_OVERLAP_MS = 86_400_000;

/** Explicit `--since` wins; else the last successful watermark minus one day; else undefined (first run). */
export function resolveSince(input: {
  readonly explicitSince: Date | undefined;
  readonly lastSuccessfulWatermark: Date | null;
}): Date | undefined {
  if (input.explicitSince !== undefined) {
    return input.explicitSince;
  }
  if (input.lastSuccessfulWatermark === null) {
    return undefined;
  }
  return new Date(input.lastSuccessfulWatermark.getTime() - WATERMARK_OVERLAP_MS);
}

/**
 * base = max(previous, …seen); with holds → min(base ?? +∞, …holds). A hold is the instant a
 * failed or unpublished item must be re-covered from, so the next default window (hold − 1 day)
 * includes it. Null when there is nothing to fold.
 */
export function foldWatermark(input: {
  readonly previous: Date | null;
  readonly seen: readonly Date[];
  readonly holds: readonly Date[];
}): Date | null {
  const candidates = [...(input.previous === null ? [] : [input.previous]), ...input.seen].map(
    (instant) => instant.getTime(),
  );
  const base = candidates.length === 0 ? null : Math.max(...candidates);
  if (input.holds.length === 0) {
    return base === null ? null : new Date(base);
  }
  const lowestHold = Math.min(...input.holds.map((instant) => instant.getTime()));
  return new Date(base === null ? lowestHold : Math.min(base, lowestHold));
}
