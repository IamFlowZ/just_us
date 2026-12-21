/**
 * Failure kinds per run (M1-08 S2): `ingest_runs.counts.failedByKind` says what failed, not only how
 * many, so QA can tell a load conflict from a schema drift or a menu refusal. Pure.
 */
import type { SerializedError } from '@just-us/shared';
import type { WatermarkHold } from './watermark.js';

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
  /**
   * M1-12 (design §12). Each expired hold, by item key, for QA's record: a hold is resolved only by
   * a later succeeded full pass or a later succeeded run whose `retriedKeys` contains its key.
   */
  readonly expiredHolds?: readonly { readonly key: string; readonly at: string }[];
  /**
   * M1-12 (design §12). Written by every run that is not a full pass (an incremental window, a
   * `--bill` run, a refused Senate menu): the keys of the items it fetched and stored or confirmed
   * unchanged, sorted. Absent on a full pass, which covers the whole scope.
   */
  readonly retriedKeys?: readonly string[];
  readonly votesMoved?: number;
  /**
   * M2-18 U1. Bills whose latest_action_* the in-transaction recompute rewrote. 0 in steady state:
   * anything else means the mapper rule and the SQL rule disagree.
   */
  readonly latestActionsCorrected?: number;
  /** M2-18 U2. Source URLs refused (not absolute http(s) with a domain host) and nulled or dropped. */
  readonly rejectedUrls?: number;
}

/**
 * The S2 keys to spread into a run's counts: `failedByKind` from the kinds (absent when there are
 * none), `holdsExpired`, `votesMoved`, `latestActionsCorrected` and `rejectedUrls` only when positive, `holdsExpiredOldestAt` beside
 * `holdsExpired` when known (M1-12, QA's record of expired holds).
 */
export function optionalRunCounts(input: {
  readonly failureKinds?: readonly string[] | undefined;
  readonly holdsExpired?: number | undefined;
  /** M1-12. Written (as ISO) only when holdsExpired > 0 and this is not null. */
  readonly holdsExpiredOldestAt?: Date | null | undefined;
  /** M1-12 §12. Written (key, ISO instant) only when holdsExpired > 0 and non-empty. */
  readonly expiredHolds?: readonly WatermarkHold[] | undefined;
  /** M1-12 §12. undefined on a full pass; otherwise written, even empty (a run that retried nothing). */
  readonly retriedKeys?: readonly string[] | undefined;
  readonly votesMoved?: number | undefined;
  /** M2-18. Written only when positive. */
  readonly latestActionsCorrected?: number | undefined;
  /** M2-18. Written only when positive. */
  readonly rejectedUrls?: number | undefined;
}): OptionalRunCounts {
  const failedByKind = countFailureKinds(input.failureKinds ?? []);
  const holdsExpired = input.holdsExpired ?? 0;
  const votesMoved = input.votesMoved ?? 0;
  const latestActionsCorrected = input.latestActionsCorrected ?? 0;
  const rejectedUrls = input.rejectedUrls ?? 0;
  const oldestAt = input.holdsExpiredOldestAt ?? null;
  return {
    ...(failedByKind === undefined ? {} : { failedByKind }),
    ...(holdsExpired > 0 ? { holdsExpired } : {}),
    ...(holdsExpired > 0 && oldestAt !== null
      ? { holdsExpiredOldestAt: oldestAt.toISOString() }
      : {}),
    ...(holdsExpired > 0 && input.expiredHolds !== undefined && input.expiredHolds.length > 0
      ? {
          expiredHolds: input.expiredHolds.map((hold) => ({
            key: hold.key,
            at: hold.at.toISOString(),
          })),
        }
      : {}),
    ...(input.retriedKeys === undefined
      ? {}
      : { retriedKeys: [...new Set(input.retriedKeys)].toSorted() }),
    ...(votesMoved > 0 ? { votesMoved } : {}),
    ...(latestActionsCorrected > 0 ? { latestActionsCorrected } : {}),
    ...(rejectedUrls > 0 ? { rejectedUrls } : {}),
  };
}
