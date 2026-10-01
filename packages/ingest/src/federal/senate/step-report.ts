import type { IngestRunCounts } from '@just-us/db';
import { type SerializedError, serializeError } from '@just-us/shared';

/** What one step run reports; mirrors M1-04's StepReport so M1-08 can fold both into exit codes. */
export interface SenateStepReport<TCounts extends IngestRunCounts> {
  readonly scope: string;
  readonly status: 'succeeded' | 'failed';
  /** The re-fetch window's lower bound; undefined for a full pass (ingest_runs.since null). */
  readonly since: Date | undefined;
  readonly counts: TCounts;
  readonly watermark: Date | null;
  readonly error: SerializedError | null;
}

/** ingest_runs.error is bounded: a failed query's message can embed a whole payload. */
export const MAX_RUN_ERROR_LENGTH = 2_000;
const ELLIPSIS = '…';

/** `${code}: ${message}` (the error name when there is no string code), at most MAX_RUN_ERROR_LENGTH characters. */
export function formatRunError(error: unknown): string {
  const serialized = serializeError(error);
  const text = `${serialized.code ?? serialized.type}: ${serialized.message}`;
  return text.length > MAX_RUN_ERROR_LENGTH
    ? `${text.slice(0, MAX_RUN_ERROR_LENGTH - ELLIPSIS.length)}${ELLIPSIS}`
    : text;
}
