/**
 * Failure kinds per run (M1-08 S2): `ingest_runs.counts.failedByKind` says what failed, not only how
 * many, so QA can tell a load conflict from a schema drift or a menu refusal. Pure.
 */
import type { SerializedError } from '@just-us/shared';

/** Failure kinds a step records itself; every other kind comes from the error ({@link failureKindOf}). */
export const RECORDED_FAILURE_KINDS = {
  /** A Senate menu refused as empty, stale or truncated (the run fell back to an incremental plan). */
  menuLostVotes: 'menu-lost-votes',
  /** A crosswalk (scheme, value) already held by another legislator: planned around, not written. */
  identifierConflict: 'identifier-conflict',
} as const;

/** One of the values of {@link RECORDED_FAILURE_KINDS}. */
export type RecordedFailureKind =
  (typeof RECORDED_FAILURE_KINDS)[keyof typeof RECORDED_FAILURE_KINDS];

/**
 * The kind of a failed item: its `context.invariant` when that is a non-empty string, else its code,
 * else its type: 'tally-mismatch' | 'HTTP_SCHEMA_MISMATCH' | 'HTTP_RETRY_EXHAUSTED' | 'TypeError'.
 */
export function failureKindOf(error: SerializedError): string {
  const invariant = error.context?.['invariant'];
  if (typeof invariant === 'string' && invariant !== '') {
    return invariant;
  }
  return error.code ?? error.type;
}

function compareCodeUnits(left: string, right: string): number {
  if (left < right) {
    return -1;
  }
  return left > right ? 1 : 0;
}

/**
 * `{ kind: n }` with keys sorted (so stored counts diff cleanly); undefined for no kinds, so the
 * counts key is omitted and a clean run writes the same counts shape as before M1-08.
 */
export function countFailureKinds(
  kinds: readonly string[],
): Readonly<Record<string, number>> | undefined {
  if (kinds.length === 0) {
    return undefined;
  }
  const counts = new Map<string, number>();
  for (const kind of kinds) {
    counts.set(kind, (counts.get(kind) ?? 0) + 1);
  }
  return Object.fromEntries(
    [...counts].toSorted(([left], [right]) => compareCodeUnits(left, right)),
  );
}

/** The optional S2 count keys; each is present only when it is non-zero. */
export interface OptionalRunCounts {
  readonly failedByKind?: Readonly<Record<string, number>>;
  readonly holdsExpired?: number;
  /** M1-12. ISO instant of the run's oldest expired hold: present exactly when holdsExpired is. */
  readonly holdsExpiredOldestAt?: string;
  readonly votesMoved?: number;
}

/**
 * The S2 keys to spread into a run's counts: `failedByKind` from the kinds (absent when there are
 * none), `holdsExpired` and `votesMoved` only when positive, `holdsExpiredOldestAt` beside
 * `holdsExpired` when known (M1-12, QA's record of expired holds).
 */
export function optionalRunCounts(input: {
  readonly failureKinds?: readonly string[] | undefined;
  readonly holdsExpired?: number | undefined;
  /** M1-12. Written (as ISO) only when holdsExpired > 0 and this is not null. */
  readonly holdsExpiredOldestAt?: Date | null | undefined;
  readonly votesMoved?: number | undefined;
}): OptionalRunCounts {
  const failedByKind = countFailureKinds(input.failureKinds ?? []);
  const holdsExpired = input.holdsExpired ?? 0;
  const votesMoved = input.votesMoved ?? 0;
  const oldestAt = input.holdsExpiredOldestAt ?? null;
  return {
    ...(failedByKind === undefined ? {} : { failedByKind }),
    ...(holdsExpired > 0 ? { holdsExpired } : {}),
    ...(holdsExpired > 0 && oldestAt !== null
      ? { holdsExpiredOldestAt: oldestAt.toISOString() }
      : {}),
    ...(votesMoved > 0 ? { votesMoved } : {}),
  };
}
