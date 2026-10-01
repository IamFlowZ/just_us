/**
 * The source's own vote-count total, read back from a stored `votes.raw` envelope (design §3.9 step
 * 3). The DB-only re-resolution pass needs the same `countedTotal` the mapper had. The count columns
 * are no substitute: a column the source gave no count for is back-filled from the printed names,
 * which would make "the counts account for every printed name" true by construction.
 */
import { z } from 'zod';
import type { RawAdapter } from './bill-record.js';

const NON_NEGATIVE_INTEGER_PATTERN = /^\d+$/;

/** API adapter: the vote event itself, `counts[].value` numbers. */
const apiVoteEnvelopeSchema = z.object({
  adapter: z.literal('openstates-api-v3' satisfies RawAdapter),
  payload: z
    .object({ counts: z.array(z.object({ value: z.number().int().nonnegative() }).loose()) })
    .loose(),
});

/** Bulk adapter: the joined CSV rows, `counts[].value` digit strings. */
const bulkVoteEnvelopeSchema = z.object({
  adapter: z.literal('openstates-bulk-csv-2' satisfies RawAdapter),
  payload: z
    .object({
      counts: z.array(
        z
          .object({ value: z.string().regex(NON_NEGATIVE_INTEGER_PATTERN).transform(Number) })
          .loose(),
      ),
    })
    .loose(),
});

const storedVoteEnvelopeSchema = z.discriminatedUnion('adapter', [
  apiVoteEnvelopeSchema,
  bulkVoteEnvelopeSchema,
]);

/**
 * Σ counts[].value as the source recorded them, or null when `raw` is not a vote envelope we wrote
 * (or a total is not a safe integer): an unknown total makes the presiding-officer rule fail closed.
 */
export function readSourceCountedTotal(raw: unknown): number | null {
  const parsed = storedVoteEnvelopeSchema.safeParse(raw);
  if (!parsed.success) {
    return null;
  }
  const total = parsed.data.payload.counts.reduce((sum, count) => sum + count.value, 0);
  return Number.isSafeInteger(total) ? total : null;
}
