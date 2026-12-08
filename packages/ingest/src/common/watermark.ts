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

/**
 * A failed item holds its scope's watermark at most this long (M1-08 P1): the Senate full-pass
 * interval, the planned Indiana `--full` cadence and the weekly digest cadence. A failure older than
 * a week is a defect to fix, not an outage to wait out, and the cap bounds every incremental window.
 */
export const MAX_WATERMARK_HOLD_AGE_MS = 7 * 86_400_000;

/** A failed item's claim on the watermark. */
export interface WatermarkHold {
  /** The item key, for the log: '119-hr-5103', '119-2-00244', 'ocd-bill/…'. */
  readonly key: string;
  /** The instant the next default window must still cover. */
  readonly at: Date;
}

/** Holds split by age. */
export interface PartitionedWatermarkHolds {
  readonly active: readonly WatermarkHold[];
  readonly expired: readonly WatermarkHold[];
}

/**
 * Pure. A hold at or after `now − maxAgeMs` stays active; an older one expires: it no longer pulls the
 * watermark back, and the caller logs it and counts `holdsExpired`. Order within each list is the
 * input order. Pass `active.map((hold) => hold.at)` to {@link foldWatermark} as its holds.
 * @throws RangeError when `now` is an invalid Date, `maxAgeMs` is not a positive safe integer, or a
 * hold's instant is invalid (programmer errors).
 */
export function partitionWatermarkHolds(
  holds: readonly WatermarkHold[],
  now: Date,
  maxAgeMs: number = MAX_WATERMARK_HOLD_AGE_MS,
): PartitionedWatermarkHolds {
  if (Number.isNaN(now.getTime())) {
    throw new RangeError('partitionWatermarkHolds: now is an invalid Date');
  }
  if (!Number.isSafeInteger(maxAgeMs) || maxAgeMs <= 0) {
    throw new RangeError(
      `partitionWatermarkHolds: maxAgeMs must be a positive safe integer, got ${maxAgeMs}`,
    );
  }
  const oldestActive = now.getTime() - maxAgeMs;
  const active: WatermarkHold[] = [];
  const expired: WatermarkHold[] = [];
  for (const hold of holds) {
    const at = hold.at.getTime();
    if (Number.isNaN(at)) {
      throw new RangeError(`partitionWatermarkHolds: hold ${hold.key} has an invalid Date`);
    }
    (at >= oldestActive ? active : expired).push(hold);
  }
  return { active, expired };
}

/** The earliest instant among `holds` (M1-12: what QA keeps on record for expired ones); null for none. Pure. */
export function earliestHoldAt(holds: readonly WatermarkHold[]): Date | null {
  const earliest = earliestOf(holds.map((hold) => hold.at.getTime()));
  return earliest === null ? null : new Date(earliest);
}
