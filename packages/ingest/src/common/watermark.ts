/**
 * Watermarks: where the next run's default `--since` starts (CLAUDE.md ingestion rule: the last
 * successful watermark minus a one-day overlap). Pure.
 */

/** The overlap between runs: one day. */
export const WATERMARK_OVERLAP_MS = 86_400_000;

/**
 * An explicit `--since` wins; otherwise the last successful watermark minus one day; otherwise
 * `undefined` (a scope's first run).
 */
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

function latestOf(instants: readonly number[]): number | null {
  return instants.reduce<number | null>(
    (latest, instant) => (latest === null || instant > latest ? instant : latest),
    null,
  );
}

function earliestOf(instants: readonly number[]): number | null {
  return instants.reduce<number | null>(
    (earliest, instant) => (earliest === null || instant < earliest ? instant : earliest),
    null,
  );
}

/**
 * `base = max(previous, …seen)`; with holds, `min(base ?? +∞, …holds)`. A hold is a failed item's
 * update instant, so the next default window (hold − 1 day) covers it again. Without holds the
 * watermark never moves backwards: an explicit `--since` cannot lower it, only a failure can.
 */
export function foldWatermark(input: {
  readonly previous: Date | null;
  readonly seen: readonly Date[];
  readonly holds: readonly Date[];
}): Date | null {
  const candidates = [
    ...(input.previous === null ? [] : [input.previous.getTime()]),
    ...input.seen.map((instant) => instant.getTime()),
  ];
  const base = latestOf(candidates);
  const earliestHold = earliestOf(input.holds.map((instant) => instant.getTime()));
  if (earliestHold === null) {
    return base === null ? null : new Date(base);
  }
  return new Date(base === null ? earliestHold : Math.min(base, earliestHold));
}
