/**
 * What an upsert did to each row. `ingest_runs.counts` records the same three numbers.
 */

/** `inserted`: the row is new. `updated`: a managed column changed. `unchanged`: nothing written. */
export const UPSERT_OUTCOMES = ['inserted', 'updated', 'unchanged'] as const;
/** One of `UPSERT_OUTCOMES`. */
export type UpsertOutcome = (typeof UPSERT_OUTCOMES)[number];

/** How many rows of a load ended in each outcome. */
export type UpsertOutcomeCounts = Readonly<Record<UpsertOutcome, number>>;

/** Tallies per-row outcomes, e.g. the result of `upsertBySourceKey` or `replaceChildSet`'s rows. */
export function countUpsertOutcomes(
  rows: ReadonlyArray<{ readonly outcome: UpsertOutcome }>,
): UpsertOutcomeCounts {
  const countOf = (outcome: UpsertOutcome): number =>
    rows.filter((row) => row.outcome === outcome).length;
  return {
    inserted: countOf('inserted'),
    updated: countOf('updated'),
    unchanged: countOf('unchanged'),
  };
}
