/**
 * Statement batching for multi-row inserts. Postgres accepts at most 65535 bind parameters per
 * statement, so wide tables (bills has 26 columns, votes 34) need their rows chunked.
 */
import { InvalidLoaderArgumentError } from '../errors.js';

/** Postgres's hard limit on bind parameters per statement (a 16-bit count). */
export const POSTGRES_MAX_BIND_PARAMETERS = 65_535;

/** Upper bound on rows per statement even for narrow tables, keeping RETURNING payloads modest. */
export const DEFAULT_MAX_ROWS_PER_STATEMENT = 1_000;

/** Largest row count whose bind parameters fit in one statement for a table of `columnCount` columns. */
export function computeMaxRowsPerStatement(
  columnCount: number,
  cap: number = DEFAULT_MAX_ROWS_PER_STATEMENT,
): number {
  if (!Number.isInteger(columnCount) || columnCount < 1) {
    throw new InvalidLoaderArgumentError(
      `columnCount must be a positive integer, got ${columnCount}`,
    );
  }
  if (!Number.isInteger(cap) || cap < 1) {
    throw new InvalidLoaderArgumentError(`cap must be a positive integer, got ${cap}`);
  }
  return Math.max(1, Math.min(cap, Math.floor(POSTGRES_MAX_BIND_PARAMETERS / columnCount)));
}

/** Splits `items` into consecutive chunks of at most `chunkSize` items, preserving order. */
export function chunkArray<T>(
  items: ReadonlyArray<T>,
  chunkSize: number,
): ReadonlyArray<ReadonlyArray<T>> {
  if (!Number.isInteger(chunkSize) || chunkSize < 1) {
    throw new InvalidLoaderArgumentError(`chunkSize must be a positive integer, got ${chunkSize}`);
  }
  const chunks: T[][] = [];
  for (let start = 0; start < items.length; start += chunkSize) {
    chunks.push(items.slice(start, start + chunkSize));
  }
  return chunks;
}
