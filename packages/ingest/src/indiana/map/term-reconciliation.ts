/**
 * Term reconciliation as a pure plan (design §4.2 step 5): what to close, open and update for the
 * observed seats, given the live open terms. The loader applies the plan in one transaction.
 */
import type { Chamber } from '@just-us/db';
import {
  type DerivedTermDate,
  deriveTermEnd,
  deriveTermStart,
  type ObservationWindow,
} from './term-dates.js';

/** A legislator observed in a seat this run. */
export interface ObservedSeat {
  readonly legislatorId: string;
  readonly districtId: string;
  readonly chamber: Chamber;
  readonly party: string | null;
}

/** A live open term as stored. */
export interface StoredOpenTerm {
  readonly id: string;
  readonly legislatorId: string;
  readonly districtId: string;
  readonly startOn: string;
  readonly party: string | null;
}

/** What to write. */
export interface TermReconciliationPlan {
  /** Open terms in another district or chamber: close with the derived inclusive last day. */
  readonly closes: readonly { readonly termId: string; readonly end: DerivedTermDate }[];
  /** The open term in the observed district, whose party changed. */
  readonly partyUpdates: readonly { readonly termId: string; readonly party: string | null }[];
  /** Seats without an open term there: open from the derived first day. */
  readonly opens: readonly (ObservedSeat & { readonly start: DerivedTermDate })[];
  /** Seats whose open term already matches. */
  readonly unchanged: number;
}

/**
 * Per observed legislator: the open term in the observed district stays (its party follows the
 * person); every other open term closes (deriveTermEnd); with no open term in the district, one
 * opens (deriveTermStart). Legislators not observed are not touched here (the deactivation sweep
 * handles them).
 */
export function planTermReconciliation(
  seats: readonly ObservedSeat[],
  openTerms: readonly StoredOpenTerm[],
  window: ObservationWindow,
): TermReconciliationPlan {
  const closes: { termId: string; end: DerivedTermDate }[] = [];
  const partyUpdates: { termId: string; party: string | null }[] = [];
  const opens: (ObservedSeat & { start: DerivedTermDate })[] = [];
  let unchanged = 0;
  const start = deriveTermStart(window);
  for (const seat of seats) {
    const own = openTerms.filter((term) => term.legislatorId === seat.legislatorId);
    const current = own.find((term) => term.districtId === seat.districtId);
    for (const term of own) {
      if (term !== current) {
        closes.push({ termId: term.id, end: deriveTermEnd(window, term.startOn) });
      }
    }
    if (current === undefined) {
      opens.push({ ...seat, start });
    } else if (current.party !== seat.party) {
      partyUpdates.push({ termId: current.id, party: seat.party });
    } else {
      unchanged += 1;
    }
  }
  return { closes, partyUpdates, opens, unchanged };
}
