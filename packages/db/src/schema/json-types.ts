/**
 * Shapes of the typed `jsonb` columns. Keys follow docs/design/schema.md verbatim (snake_case)
 * because they describe what is stored, not a TypeScript API.
 */

/** One entry of `bill_versions.links`: `[{ media_type, url }]`. */
export interface BillVersionLink {
  readonly media_type: string;
  readonly url: string;
}

/**
 * One entry of `votes.documents`: `[{ type, number, title }]`. Senate en bloc votes carry
 * dozens; amendment votes can have an empty number.
 */
export interface VoteDocument {
  readonly type: string;
  readonly number: string | null;
  readonly title: string | null;
}

/**
 * `ingest_runs.counts`:
 * `{ fetched, inserted, updated, unchanged, restored, removed, skipped, failed }`. `restored` and
 * `removed` count soft-delete transitions (design rule 6); both stay 0 on a no-op re-run.
 */
export interface IngestRunCounts {
  readonly fetched?: number;
  readonly inserted?: number;
  readonly updated?: number;
  readonly unchanged?: number;
  readonly restored?: number;
  readonly removed?: number;
  readonly skipped?: number;
  readonly failed?: number;
}
