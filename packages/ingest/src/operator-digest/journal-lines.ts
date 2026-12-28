/**
 * `journalctl -o json` lines (M2-26 §3.2): an envelope whose MESSAGE is, for our own streams, one JSON
 * log line. Other text under the same identifier or unit is not ours and is skipped.
 */
import { err, ok, type Result } from '@just-us/shared';
import { z } from 'zod';

const MICROSECONDS_PER_MILLISECOND = 1_000;

const journalEntrySchema = z.object({
  /** Microseconds since the epoch. */
  __REALTIME_TIMESTAMP: z.string().regex(/^\d{1,17}$/),
  /** A string, or an array of bytes when it is not valid text, null when journalctl left it out, or absent. */
  MESSAGE: z.unknown().optional(),
});

/** One of our log lines. */
export interface JournalRecord {
  readonly at: Date;
  readonly record: unknown;
}

function parseJson(text: string): Result<unknown, 'not-json'> {
  try {
    return ok(JSON.parse(text));
  } catch {
    return err('not-json');
  }
}

/** The log records of a capture, or `capture-malformed` when a line is not a journal entry. */
export async function readJournalRecords(
  lines: AsyncIterable<string>,
): Promise<Result<readonly JournalRecord[], 'capture-malformed'>> {
  const records: JournalRecord[] = [];
  for await (const line of lines) {
    if (line === '') {
      continue;
    }
    const envelope = parseJson(line);
    const entry = journalEntrySchema.safeParse(envelope.ok ? envelope.value : undefined);
    if (!entry.success) {
      return err('capture-malformed');
    }
    const { MESSAGE: message, __REALTIME_TIMESTAMP: microseconds } = entry.data;
    const record = typeof message === 'string' ? parseJson(message) : err('not-json');
    if (record.ok) {
      const at = new Date(Math.floor(Number(microseconds) / MICROSECONDS_PER_MILLISECOND));
      records.push({ at, record: record.value });
    }
  }
  return ok(records);
}
