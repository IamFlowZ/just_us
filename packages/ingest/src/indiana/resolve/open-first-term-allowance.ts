/**
 * The seat tests the vote resolver and QA share (M2-14 §3.2a as narrowed by M2-21). Pure and total.
 * The SQL twin is `open-first-term-allowance-sql.ts`; a shared truth table
 * (`test-support/seat-test-truth-table.ts`) pins the two to the same answers.
 */
import type { TermDateSource } from '@just-us/db';

/**
 * The only start source whose earliest term counts as open-ended backwards. A derived start is a sync
 * lower bound (map/term-dates.ts); a published start is a date a source states.
 */
export const OPEN_BACKWARDS_START_SOURCE = 'derived' as const satisfies TermDateSource;

/** The parts of a live term the seat tests read. Chamber is filtered by callers. */
export interface SeatTestTerm {
  /** 'YYYY-MM-DD'. */
  readonly startOn: string;
  /** Inclusive last day in office; null while the seat is held. */
  readonly endOn: string | null;
  readonly startSource: TermDateSource;
}

/** Earliest `startOn` among live terms; null when there are none. */
export function earliestStartOn(terms: readonly Pick<SeatTestTerm, 'startOn'>[]): string | null {
  return terms.reduce<string | null>(
    (earliest, term) => (earliest === null || term.startOn < earliest ? term.startOn : earliest),
    null,
  );
}

function endBoundHolds(term: Pick<SeatTestTerm, 'endOn'>, date: string): boolean {
  return term.endOn === null || date <= term.endOn;
}

/** Strict: startOn ≤ date and (endOn is null or date ≤ endOn). */
export function termSeatsOn(term: SeatTestTerm, date: string): boolean {
  return term.startOn <= date && endBoundHolds(term, date);
}

/**
 * M2-14 §3.2a as narrowed by M2-21: the term's start is ignored (open-ended backwards) only when it
 * starts on the legislator's earliest live start AND that start is derived. A published start is a
 * date a source states, so a vote before it is not this legislator's in that seat. Per term: two
 * earliest terms on the same day are judged by their own sources. False when there is no earliest
 * start (no live terms), which keeps the function total.
 */
export function isOpenBackwardsTerm(
  term: Pick<SeatTestTerm, 'startOn' | 'startSource'>,
  earliestStartOnOfLegislator: string | null,
): boolean {
  return (
    earliestStartOnOfLegislator !== null &&
    term.startOn === earliestStartOnOfLegislator &&
    term.startSource === OPEN_BACKWARDS_START_SOURCE
  );
}

/** (startOn ≤ date or isOpenBackwardsTerm) and (endOn is null or date ≤ endOn). */
export function termSeatsOnWithOpenFirstTerm(
  term: SeatTestTerm,
  earliestStartOnOfLegislator: string | null,
  date: string,
): boolean {
  return (
    (term.startOn <= date || isOpenBackwardsTerm(term, earliestStartOnOfLegislator)) &&
    endBoundHolds(term, date)
  );
}
