/**
 * QA's record of expired watermark holds (M1-12 AC10, rule of design §12). M1-08 P1 caps a hold at
 * seven days; once it expires, the default window moves past the failed item and no longer retries
 * it, and the next clean run used to hide the failure although nothing fixed it. Pure.
 */
import type { RunStatus } from '@just-us/db';

/** One expired hold as the run row stores it: the item key and its ISO instant. */
export interface ExpiredHold {
  readonly key: string;
  readonly at: string;
}

/** The fields of a run the record needs (QaRunRow's subset, counts already read). */
export interface ExpiredHoldRun {
  readonly status: RunStatus;
  /** ISO. */
  readonly startedAt: string;
  /** ISO; null = no window (a full pass, unless `retriedKeys` says the run was partial). */
  readonly since: string | null;
  readonly holdsExpired: number;
  /** ISO; null when none expired, or for a row written before M1-12. */
  readonly holdsExpiredOldestAt: string | null;
  /** The expired holds by key; null or absent for a row written before the §12 rule (count only). */
  readonly expiredHolds?: readonly ExpiredHold[] | null | undefined;
  /** Keys of the items a partial run loaded; null or absent on a full pass or a row written before §12. */
  readonly retriedKeys?: readonly string[] | null | undefined;
}

/** A pass over the whole scope: no window, and no list of retried items. */
function isFullPass(run: ExpiredHoldRun): boolean {
  return run.since === null && (run.retriedKeys ?? null) === null;
}

/**
 * Whether `later` resolves the hold `key` (null: a legacy row's anonymous holds) that `expiring`
 * recorded: it started after it, succeeded, and either covered the whole scope or retried the item.
 */
function resolves(later: ExpiredHoldRun, expiring: ExpiredHoldRun, key: string | null): boolean {
  if (later.status !== 'succeeded') {
    return false;
  }
  if (Date.parse(later.startedAt) <= Date.parse(expiring.startedAt)) {
    return false;
  }
  if (isFullPass(later)) {
    return true;
  }
  return key !== null && (later.retriedKeys ?? []).includes(key);
}

/**
 * Design §12. An expired hold stays on record until a LATER run of the same scope that SUCCEEDED
 * either (a) was a full pass (no `since`, no `retriedKeys`) or (b) retried the held item itself (its
 * key is among the run's `retriedKeys`: fetched and stored, or confirmed unchanged). A run that
 * fetched nothing for the item (a 304 menu, a window that did not include it, a failed run) never
 * resolves it. Holds are counted once per key (an item that expires again is the same item); a row
 * written before §12 has no keys, so its `holdsExpired` count clears only on a full pass. Returns
 * the count and the oldest instant over the holds still on record.
 */
export function unresolvedExpiredHolds(runs: readonly ExpiredHoldRun[]): {
  readonly count: number;
  readonly oldestAt: string | null;
} {
  const keyed = new Map<string, string>();
  let anonymousCount = 0;
  const anonymousInstants: string[] = [];
  for (const run of runs) {
    if (run.holdsExpired <= 0) {
      continue;
    }
    const holds = run.expiredHolds ?? null;
    if (holds === null) {
      if (!runs.some((later) => resolves(later, run, null))) {
        anonymousCount += run.holdsExpired;
        if (run.holdsExpiredOldestAt !== null) {
          anonymousInstants.push(run.holdsExpiredOldestAt);
        }
      }
      continue;
    }
    for (const hold of holds) {
      if (runs.some((later) => resolves(later, run, hold.key))) {
        continue;
      }
      const previous = keyed.get(hold.key);
      if (previous === undefined || Date.parse(hold.at) < Date.parse(previous)) {
        keyed.set(hold.key, hold.at);
      }
    }
  }
  const instants = [...keyed.values(), ...anonymousInstants];
  const oldestAt = instants.reduce<string | null>(
    (oldest, at) => (oldest === null || Date.parse(at) < Date.parse(oldest) ? at : oldest),
    null,
  );
  return { count: keyed.size + anonymousCount, oldestAt };
}
