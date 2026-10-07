/**
 * What a load did to each row. `ingest_runs.counts` records the same keys.
 */

/** Everything a load can do to a row. `ingest_runs.counts` records the same keys. */
export const LOAD_OUTCOMES = ['inserted', 'updated', 'unchanged', 'restored', 'removed'] as const;
/** One of `LOAD_OUTCOMES`. */
export type LoadOutcome = (typeof LOAD_OUTCOMES)[number];

/**
 * What a load did to one incoming row:
 * - `inserted`: the row is new.
 * - `updated`: a managed column changed.
 * - `unchanged`: nothing was written.
 * - `restored`: the row had been removed and is live again, with the same id. Its managed columns
 *   now match the incoming row, whether or not they differed, so `restored` takes precedence over
 *   `updated`.
 *
 * `removed` never applies to an incoming row. It is counted separately (`removedCount`).
 */
export const UPSERT_OUTCOMES = [
  'inserted',
  'updated',
  'unchanged',
  'restored',
] as const satisfies ReadonlyArray<LoadOutcome>;
/** One of `UPSERT_OUTCOMES`. */
export type UpsertOutcome = (typeof UPSERT_OUTCOMES)[number];

/** How many incoming rows ended in each outcome. Always has all four keys. */
export type UpsertOutcomeCounts = Readonly<Record<UpsertOutcome, number>>;
/** How many rows a load touched per outcome, removals included. Always has all five keys. */
export type LoadOutcomeCounts = Readonly<Record<LoadOutcome, number>>;

/** Tallies per-row outcomes, e.g. of `upsertBySourceKey` or `replaceChildSet(...).rows`. */
export function countUpsertOutcomes(
  rows: ReadonlyArray<{ readonly outcome: UpsertOutcome }>,
): UpsertOutcomeCounts {
  const countOf = (outcome: UpsertOutcome): number =>
    rows.filter((row) => row.outcome === outcome).length;
  return {
    inserted: countOf('inserted'),
    updated: countOf('updated'),
    unchanged: countOf('unchanged'),
    restored: countOf('restored'),
  };
}

/**
 * A child-set replacement's per-row outcomes plus the children it marked removed, for
 * `ingest_runs.counts`.
 */
export function countChildSetOutcomes(replacement: {
  readonly rows: ReadonlyArray<{ readonly outcome: UpsertOutcome }>;
  readonly removedCount: number;
}): LoadOutcomeCounts {
  return { ...countUpsertOutcomes(replacement.rows), removed: replacement.removedCount };
}

/*
 * TODO(PG18), noted 2026-10-03. PostgreSQL 18 adds `RETURNING old.*, new.*` to insert … on conflict
 * do update. Switch outcome detection to it when the project moves off PostgreSQL 17
 * (docker-compose.yml):
 * - `old.id is null` replaces `xmax = 0` (inserted);
 * - `old.removed_at is not null` replaces the three pre-write reads of removed keys
 *   (selectRemovedSourceKeys, selectRemovedNaturalKeys, selectRemovedChildKeys). That makes
 *   `restored` exact even without serialized writers, and saves one round trip per call or chunk.
 * Rows the conflict guard skips are still not returned, so the follow-up SELECT for unchanged rows
 * stays.
 */

/**
 * The outcome of a row that `insert ... on conflict do update` returned (the conflict guard skips
 * `unchanged` rows, so they are never returned): `inserted` when `xmax = 0`, `restored` when the
 * pre-write read saw its key removed, otherwise `updated`.
 */
export function classifyWrittenRow(written: {
  readonly wasInserted: boolean;
  readonly wasRemovedBeforeWrite: boolean;
}): Exclude<UpsertOutcome, 'unchanged'> {
  if (written.wasInserted) {
    return 'inserted';
  }
  return written.wasRemovedBeforeWrite ? 'restored' : 'updated';
}
