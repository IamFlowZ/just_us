/**
 * How the bills step counts and reports one bill's LSA digest (M2-11 design §3.5, §4.3). Pure: the
 * step applies the increments and writes the warnings to its logger.
 */
import type { IndianaDigestOutcome } from '../load/reconcile-indiana-digest.js';
import type { IndianaDigestDraft } from '../map/map-digest.js';
import type { MappingIssue } from '../map/mapping-issues.js';
import type { IndianaBillsRunCounts } from './indiana-report.js';

/** The warn line of a bill whose abstracts carry two different digests. */
export const DIGEST_AMBIGUOUS_LOG_MESSAGE =
  'Indiana bill has several different digests; stored digest left as is';
/**
 * The warn line of a bill with an abstract whose note is not `Digest`. If Open States renames or
 * blanks the note, every bill maps to `absent` and the run retires every stored digest: this line
 * (one per bill) and `digestsUnattached` are the loud signal.
 */
export const DIGEST_NOTE_UNRECOGNISED_LOG_MESSAGE =
  "Indiana bill has an abstract whose note is not 'Digest'; it was ignored";

/** The digest count keys of the bills run. */
export type DigestCountKey = Extract<
  keyof IndianaBillsRunCounts,
  | 'digestsInserted'
  | 'digestsSuperseded'
  | 'digestsUnchanged'
  | 'digestsRetired'
  | 'digestsAbsent'
  | 'digestsUnattached'
>;

/** One increment per bill: exactly one key set to 1. */
export type DigestCountIncrement = Readonly<Partial<Record<DigestCountKey, number>>>;

function hasUnrecognisedNote(issues: readonly MappingIssue[]): boolean {
  return issues.some((issue) => issue.kind === 'abstract-not-digest');
}

/**
 * The run-count increment of one loaded bill. A bill with no digest whose source nevertheless had
 * an abstract under another note counts as `digestsUnattached`, not `digestsAbsent`: the source had
 * text we did not attach. A retirement stays `digestsRetired` (it is a write and must show).
 */
export function digestCountsOf(
  outcome: IndianaDigestOutcome,
  issues: readonly MappingIssue[],
): DigestCountIncrement {
  switch (outcome) {
    case 'inserted':
      return { digestsInserted: 1 };
    case 'superseded':
    case 'restored':
      return { digestsSuperseded: 1 };
    case 'unchanged':
      return { digestsUnchanged: 1 };
    case 'retired':
      return { digestsRetired: 1 };
    case 'absent':
      return hasUnrecognisedNote(issues) ? { digestsUnattached: 1 } : { digestsAbsent: 1 };
    case 'deferred':
    case 'ceded':
    case 'not-provided':
      return { digestsUnattached: 1 };
  }
}

/** A dry run reads nothing, so only what the draft alone shows is counted. */
export function dryRunDigestCounts(
  digest: IndianaDigestDraft,
  issues: readonly MappingIssue[],
): DigestCountIncrement {
  if (hasUnrecognisedNote(issues)) {
    return digest.kind === 'digest' ? {} : { digestsUnattached: 1 };
  }
  return digest.kind === 'absent' ? { digestsAbsent: 1 } : {};
}

/** The warn lines one bill's digest issues produce (messages only; the step adds the bill ids). */
export function digestWarnings(issues: readonly MappingIssue[]): readonly string[] {
  return [
    ...(issues.some((issue) => issue.kind === 'digest-ambiguous')
      ? [DIGEST_AMBIGUOUS_LOG_MESSAGE]
      : []),
    ...(hasUnrecognisedNote(issues) ? [DIGEST_NOTE_UNRECOGNISED_LOG_MESSAGE] : []),
  ];
}
