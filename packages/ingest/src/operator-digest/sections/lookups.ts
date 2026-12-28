/** LOOKUPS: the web server's request lines, grouped, with our own checks subtracted (M2-26 §3.3, §3.5). */
import { z } from 'zod';
import type { LookupSection } from '../digest-model.js';
import { type DigestWindow, isInWindow } from '../digest-window.js';
import { groupBy } from '../group-by.js';
import type { JournalRecord } from '../journal-lines.js';
import {
  isLookupOutcomeWord,
  LOOKUP_ATTEMPT_GROUPS,
  LOOKUP_OUTCOME_GROUPS,
  type LookupAttemptGroup,
  type LookupOutcomeWord,
} from '../lookup-outcome-groups.js';

/** `msg` of packages/web's request line. */
export const LOOKUP_REQUEST_FINISHED_MESSAGE = 'address lookup request finished';
/** `msg` of record_synthetic_lookups in deploy/bin/just-us-lib.sh. */
export const SYNTHETIC_LOOKUPS_FINISHED_MESSAGE = 'synthetic lookups finished';

/** Only the outcome word is ever read from a request line. */
const lookupLineSchema = z.object({
  msg: z.literal(LOOKUP_REQUEST_FINISHED_MESSAGE),
  outcome: z.string(),
});
const syntheticLineSchema = z.object({
  msg: z.literal(SYNTHETIC_LOOKUPS_FINISHED_MESSAGE),
  statuses: z.string().regex(/^\d{3}(?: \d{3})*$/),
});

/**
 * The only ways the invented address can end that tell us its outcome. Any other status stays in the
 * figures: a failure during our own check is worth seeing.
 */
const OUTCOME_OF_SYNTHETIC_STATUS: ReadonlyMap<string, LookupOutcomeWord> = new Map([
  ['200', 'no-match'],
  ['429', 'rate-limited'],
]);

function countBy<T>(values: readonly T[]): ReadonlyMap<T, number> {
  return new Map(
    [...groupBy(values, (value) => value)].map(([value, same]) => [value, same.length]),
  );
}

/** Pure. */
export function summarizeLookups(
  webRecords: readonly JournalRecord[],
  syntheticRecords: readonly JournalRecord[],
  window: DigestWindow,
): LookupSection {
  const words = webRecords.flatMap(({ at, record }) => {
    const line = lookupLineSchema.safeParse(record);
    return line.success && isInWindow(at, window) ? [line.data.outcome] : [];
  });
  const known = countBy(words.filter(isLookupOutcomeWord));
  const sent = countBy(
    syntheticRecords.flatMap(({ at, record }) => {
      const line = syntheticLineSchema.safeParse(record);
      return line.success && isInWindow(at, window)
        ? line.data.statuses
            .split(' ')
            .flatMap((status) => OUTCOME_OF_SYNTHETIC_STATUS.get(status) ?? [])
        : [];
    }),
  );
  // Never below zero: a marker without its request line must not take a visitor's lookup away twice.
  const syntheticOf = (outcome: LookupOutcomeWord): number =>
    Math.min(sent.get(outcome) ?? 0, known.get(outcome) ?? 0);
  const visitors = [...known]
    .map(([outcome, count]) => ({ outcome, count: count - syntheticOf(outcome) }))
    .filter(({ count }) => count > 0)
    .toSorted(
      (left, right) => right.count - left.count || left.outcome.localeCompare(right.outcome),
    );
  const totalOf = (group: LookupAttemptGroup | 'notAnAttempt'): number =>
    visitors
      .filter(({ outcome }) => LOOKUP_OUTCOME_GROUPS[outcome] === group)
      .reduce((sum, { count }) => sum + count, 0);
  const byGroup = {
    matched: totalOf('matched'),
    noMatch: totalOf('noMatch'),
    failed: totalOf('failed'),
    turnedAway: totalOf('turnedAway'),
  };
  return {
    attempted: LOOKUP_ATTEMPT_GROUPS.reduce((sum, group) => sum + byGroup[group], 0),
    byGroup,
    outcomes: visitors.filter(({ outcome }) => LOOKUP_OUTCOME_GROUPS[outcome] !== 'notAnAttempt'),
    notAttempts: totalOf('notAnAttempt'),
    unrecognised: words.filter((word) => !isLookupOutcomeWord(word)).length,
    synthetic: [...known.keys()].reduce((sum, outcome) => sum + syntheticOf(outcome), 0),
  };
}
