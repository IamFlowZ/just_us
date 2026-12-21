/**
 * What happened to each unit of work in a step, and the `ingest_runs.counts` tallied from it.
 * Pure.
 */
import type { IngestRunCounts, UpsertOutcome } from '@just-us/db';
import type { SerializedError } from '@just-us/shared';
import { failureKindOf, optionalRunCounts } from './failure-kinds.js';
import type { WatermarkHold } from './watermark.js';

/** Extra facts about a loaded item, counted separately. */
export const ITEM_TAGS = ['hydrated', 'refreshed', 'fallback', 'bill-created'] as const;
/** One of {@link ITEM_TAGS}. */
export type ItemTag = (typeof ITEM_TAGS)[number];

/**
 * Why an item was skipped: a listing that is an amendment, a listing we cannot classify, or (M1-05)
 * a Senate vote the menu lists whose detail is not published yet.
 */
export const SKIP_REASONS = ['amendment', 'unknown-legislation', 'not-published'] as const;
/** One of {@link SKIP_REASONS}. */
export type SkipReason = (typeof SKIP_REASONS)[number];

/**
 * What a root write did: the loaders' four outcomes. `restored` means a removed row (a vote) is
 * live again.
 */
export type RootWriteOutcome = UpsertOutcome;

/** One unit of work's result. */
export type ItemResult =
  | {
      readonly kind: 'loaded';
      readonly key: string;
      /** The item as a whole: `inserted` if its root is new, else `updated` if anything changed. */
      readonly outcome: RootWriteOutcome;
      readonly tags: readonly ItemTag[];
      /** Tracked-state people whose identifier matches no legislator yet (row kept, id null). */
      readonly unresolved: number;
      readonly deferredSummaries: number;
      /** The item's source update instant, for the watermark. */
      readonly seenUpdate: Date | null;
      /** Child rows (and terms) this item's load marked removed. */
      readonly removed: number;
      /** Child rows (and terms) this item's load restored; a restored root counts via `outcome`. */
      readonly restored: number;
      /**
       * M1-12 §12. false when the item was not fetched this run (a discovery listing short-circuited
       * to `unchanged`); such an item never counts as retried, so it cannot clear an expired hold.
       * Absent: fetched.
       */
      readonly fetched?: false | undefined;
      /** M2-18 U1. The loader's SQL re-check rewrote the latest action. Absent: it agreed. */
      readonly latestActionCorrected?: true | undefined;
      /** M2-18 U2. Source URLs the mapper refused (field nulled or link dropped). Absent: none. */
      readonly rejectedUrls?: number | undefined;
    }
  | { readonly kind: 'skipped'; readonly key: string; readonly reason: SkipReason }
  | {
      readonly kind: 'failed';
      readonly key: string;
      readonly error: SerializedError;
      /** A transport failure (retries exhausted); consecutive ones trip the breaker. */
      readonly transport: boolean;
      /** The failed item's update instant; the watermark is held there so the next run retries. */
      readonly holdWatermarkAt: Date | null;
    };

/**
 * `ingest_runs.counts` for the federal steps: M1-02's keys plus our own. `inserted`, `updated`,
 * `unchanged` and root restorations partition the loaded items; `restored` adds child rows made live
 * again, and `removed` counts child rows (and terms) marked removed. The two optional keys (M1-08
 * S2) are written only when non-zero, so a clean run keeps the M1-04 shape.
 */
export interface FederalRunCounts extends IngestRunCounts {
  readonly fetched: number;
  readonly inserted: number;
  readonly updated: number;
  readonly unchanged: number;
  readonly restored: number;
  readonly removed: number;
  readonly skipped: number;
  readonly failed: number;
  readonly unresolved: number;
  readonly hydrated: number;
  readonly refreshed: number;
  readonly fallback: number;
  readonly billsCreated: number;
  readonly deactivated: number;
  readonly summariesDeferred: number;
  /** `{ kind: n }` of the failed items, summing to `failed`; absent when nothing failed. */
  readonly failedByKind?: Readonly<Record<string, number>>;
  /** Failed items whose watermark hold passed the 7-day cap (P1); absent when 0. */
  readonly holdsExpired?: number;
  /** M1-12. ISO instant of the oldest of those holds; present exactly with holdsExpired. */
  readonly holdsExpiredOldestAt?: string;
  /** M1-12 §12. The expired holds by item key (see OptionalRunCounts). */
  readonly expiredHolds?: readonly { readonly key: string; readonly at: string }[];
  /** M1-12 §12. Keys of the items a non-full-pass run loaded (see OptionalRunCounts). */
  readonly retriedKeys?: readonly string[];
  /** M2-18 U1. Bills whose latest action the loader's SQL re-check corrected; absent when 0. */
  readonly latestActionsCorrected?: number;
  /** M2-18 U2. Source URLs refused and nulled or dropped; absent when 0. */
  readonly rejectedUrls?: number;
}

/** Every counter at zero. */
export const EMPTY_FEDERAL_RUN_COUNTS: FederalRunCounts = Object.freeze({
  fetched: 0,
  inserted: 0,
  updated: 0,
  unchanged: 0,
  restored: 0,
  removed: 0,
  skipped: 0,
  failed: 0,
  unresolved: 0,
  hydrated: 0,
  refreshed: 0,
  fallback: 0,
  billsCreated: 0,
  deactivated: 0,
  summariesDeferred: 0,
});

type LoadedResult = Extract<ItemResult, { readonly kind: 'loaded' }>;

function isLoaded(result: ItemResult): result is LoadedResult {
  return result.kind === 'loaded';
}

function sumOf(results: readonly LoadedResult[], pick: (result: LoadedResult) => number): number {
  return results.reduce((total, result) => total + pick(result), 0);
}

function countOutcome(results: readonly LoadedResult[], outcome: RootWriteOutcome): number {
  return results.filter((result) => result.outcome === outcome).length;
}

function countTag(results: readonly LoadedResult[], tag: ItemTag): number {
  return results.filter((result) => result.tags.includes(tag)).length;
}

/**
 * Tallies a step's results into `ingest_runs.counts`; `failedByKind` from the failed results
 * (`failureKindOf`), `holdsExpired` from the caller (the step runner partitions the holds).
 */
export function tallyCounts(
  results: readonly ItemResult[],
  extra: {
    readonly fetched: number;
    readonly deactivated?: number | undefined;
    readonly holdsExpired?: number | undefined;
    /** M1-12. The oldest expired hold's instant (QA keeps it on record). */
    readonly holdsExpiredOldestAt?: Date | null | undefined;
    /** M1-12 §12. The expired holds themselves. */
    readonly expiredHolds?: readonly WatermarkHold[] | undefined;
    /** M1-12 §12. True on a full pass: no retriedKeys. Otherwise the loaded results' keys are written. */
    readonly fullPass?: boolean | undefined;
  },
): FederalRunCounts {
  const loaded = results.filter(isLoaded);
  const failureKinds = results.flatMap((result) =>
    result.kind === 'failed' ? [failureKindOf(result.error)] : [],
  );
  return {
    fetched: extra.fetched,
    inserted: countOutcome(loaded, 'inserted'),
    updated: countOutcome(loaded, 'updated'),
    unchanged: countOutcome(loaded, 'unchanged'),
    restored: countOutcome(loaded, 'restored') + sumOf(loaded, (result) => result.restored),
    removed: sumOf(loaded, (result) => result.removed),
    skipped: results.filter((result) => result.kind === 'skipped').length,
    failed: results.filter((result) => result.kind === 'failed').length,
    unresolved: sumOf(loaded, (result) => result.unresolved),
    hydrated: countTag(loaded, 'hydrated'),
    refreshed: countTag(loaded, 'refreshed'),
    fallback: countTag(loaded, 'fallback'),
    billsCreated: countTag(loaded, 'bill-created'),
    deactivated: extra.deactivated ?? 0,
    summariesDeferred: sumOf(loaded, (result) => result.deferredSummaries),
    ...optionalRunCounts({
      failureKinds,
      holdsExpired: extra.holdsExpired,
      holdsExpiredOldestAt: extra.holdsExpiredOldestAt,
      expiredHolds: extra.expiredHolds,
      // Only items that went out count as retried: a listing short-circuited to `unchanged` proves nothing.
      retriedKeys:
        extra.fullPass === false
          ? loaded.filter((result) => result.fetched !== false).map((result) => result.key)
          : undefined,
      latestActionsCorrected: loaded.filter((result) => result.latestActionCorrected === true)
        .length,
      rejectedUrls: sumOf(loaded, (result) => result.rejectedUrls ?? 0),
    }),
  };
}

/**
 * The outcome of an item whose root and children were written separately: `inserted` or
 * `restored` when the root was, `updated` when the root or any child changed, else `unchanged`.
 */
export function combineItemOutcome(
  rootOutcome: RootWriteOutcome,
  children: readonly {
    readonly rows: ReadonlyArray<{ readonly outcome: UpsertOutcome }>;
    readonly removedCount: number;
  }[],
): RootWriteOutcome {
  if (rootOutcome !== 'unchanged') {
    return rootOutcome;
  }
  const childChanged = children.some(
    (child) => child.removedCount > 0 || child.rows.some((row) => row.outcome !== 'unchanged'),
  );
  return childChanged ? 'updated' : 'unchanged';
}
