/**
 * What QA tells the operator to run once the cause of an expired watermark hold (M1-08 P1) is
 * fixed, per scope kind (M1-13 AC5a). Under M1-12 §12 a hold leaves the record only through a later
 * successful run that is a full pass of the scope or that retried the held item itself, so every
 * remedy names one of those two, never a `--since` window on its own. Pure.
 */
import type { IngestScopeRef } from './parse-ingest-scope.js';

const MS_PER_DAY = 86_400_000;
/** 'YYYY-MM-DD' is the first ten characters of an ISO instant. */
const ISO_DATE_LENGTH = 10;

/** The UTC calendar date of an instant, 'YYYY-MM-DD'. */
function utcDate(instant: Date): string {
  return instant.toISOString().slice(0, ISO_DATE_LENGTH);
}

/** The UTC calendar day before `instant`'s, 'YYYY-MM-DD'. */
function previousUtcDate(instant: Date): string {
  return utcDate(new Date(instant.getTime() - MS_PER_DAY));
}

/** The hold's date when the record has one, else a placeholder naming where to find it. */
function holdDate(oldestAt: string | null): string {
  if (oldestAt === null) {
    return `<the hold date in the run's "watermark hold expired" log line>`;
  }
  return oldestAt.slice(0, ISO_DATE_LENGTH);
}

/**
 * The remedy sentence for an expired hold on `scope`. `generatedAt` (the report's instant) dates the
 * Senate's cheap alternative: the UTC calendar day before it. `oldestAt` (ISO, from QA's record) is
 * the oldest hold still on record, used as the `--since` date of a federal-bills rerun; null for a
 * legacy row, which names the log line instead.
 *
 *  - senate-votes c:  `--only votes --refresh` (a full pass of every Senate session, which clears the
 *                     hold); a vote never stored is also retried by `--since <yesterday>`, and the
 *                     hold clears once that run loads it.
 *  - federal-bills c: `--only bills --since <hold date>`; the hold clears once a run loads the bill.
 *  - house-votes:     the next run retries it (House lists are walked whole).
 *  - indiana-bills s: `ingest indiana --session s --full`.
 *  - any other kind:  rerun the scope with --since the hold date, or a full pass.
 */
export function describeExpiredHoldRemedy(
  scope: IngestScopeRef,
  generatedAt: Date,
  oldestAt: string | null = null,
): string {
  switch (scope.kind) {
    case 'senate-votes':
      return `after the fix: just ingest federal --congress ${scope.congress} --only votes --refresh (a full pass of every Senate session clears the hold); for a vote that was never stored, --since ${previousUtcDate(generatedAt)} also retries it and clears the hold once it loads (an older date re-fetches House roll calls too)`;
    case 'federal-bills':
      return `after the fix: just ingest federal --congress ${scope.congress} --only bills --since ${holdDate(oldestAt)} (the hold clears once a run loads the bill)`;
    case 'house-votes':
      return 'the next run retries it (House lists are walked whole)';
    case 'indiana-bills':
      return `after the fix: just ingest indiana --session ${scope.session} --full`;
    case 'federal-members':
    case 'federal-identifiers':
    case 'indiana-sessions':
    case 'indiana-people':
    case 'indiana-term-history':
    case 'unknown':
      return 'after the fix, rerun the scope with --since the hold date (or --full)';
  }
}
