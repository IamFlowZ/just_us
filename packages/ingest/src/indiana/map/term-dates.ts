/**
 * Term dates for Open States seats (design §3.6, F8). `current_role` carries no dates, so
 * `terms.start_on` / `end_on` are derived from what is known, each with its basis. `end_on` is the
 * inclusive last day in office: "current on D" ⇔ start_on ≤ D and (end_on is null or D ≤ end_on).
 * Indiana Constitution art. 4 §3: terms run "from the day next after their general election", so
 * an election-attributable change ends a seat on election day G and starts the next on G + 1.
 */
import { addDays, maxDate, minDate } from './calendar-dates.js';

/** Where a derived date comes from. */
export const TERM_DATE_BASES = ['general-election', 'initial-lower-bound', 'run-date'] as const;
/** One of {@link TERM_DATE_BASES}. */
export type TermDateBasis = (typeof TERM_DATE_BASES)[number];

/** A derived 'YYYY-MM-DD' date and its basis. */
export interface DerivedTermDate {
  readonly date: string;
  readonly basis: TermDateBasis;
}

/** What the run knows about when it observed the roster. Dates are Indiana-local 'YYYY-MM-DD'. */
export interface ObservationWindow {
  /** P: the date of the previous successful `indiana:people` run; null on the first sync. */
  readonly previousObservedOn: string | null;
  /** R: this run's date. */
  readonly observedOn: string;
  /** start_on of the latest Indiana session that has begun by R (seed dates survive, F7). */
  readonly latestStartedSessionStartOn: string | null;
}

/** After an election, /people is updated by hand, days or weeks late; changes this soon after G are attributed to G. */
export const TURNOVER_GRACE_DAYS = 60;

const NOVEMBER_INDEX = 10;
const TUESDAY = 2;
const FIRST_POSSIBLE_ELECTION_DAY = 2; // the Tuesday after the first Monday falls on Nov 2–8
const DAYS_PER_WEEK = 7;
const ELECTION_YEAR_PARITY = 2;
const ISO_DATE_LENGTH = 'YYYY-MM-DD'.length;

/** The general-election date of an even year: the first Tuesday after the first Monday of November. */
function generalElectionDate(year: number): string {
  const earliest = new Date(Date.UTC(year, NOVEMBER_INDEX, FIRST_POSSIBLE_ELECTION_DAY));
  const offset = (TUESDAY - earliest.getUTCDay() + DAYS_PER_WEEK) % DAYS_PER_WEEK;
  return new Date(Date.UTC(year, NOVEMBER_INDEX, FIRST_POSSIBLE_ELECTION_DAY + offset))
    .toISOString()
    .slice(0, ISO_DATE_LENGTH);
}

/** Indiana general elections in [fromYear, toYear] (even years): 2022-11-08, 2024-11-05, 2026-11-03, 2028-11-07. */
export function indianaGeneralElectionDates(fromYear: number, toYear: number): readonly string[] {
  const dates: string[] = [];
  for (let year = fromYear; year <= toYear; year += 1) {
    if (year % ELECTION_YEAR_PARITY === 0) {
      dates.push(generalElectionDate(year));
    }
  }
  return dates;
}

/** The latest general election strictly before `date`. */
export function latestGeneralElectionBefore(date: string): string {
  const year = Number(date.slice(0, 4));
  const candidates = indianaGeneralElectionDates(year - ELECTION_YEAR_PARITY, year).filter(
    (electionOn) => electionOn < date,
  );
  const latest = candidates.at(-1);
  if (latest === undefined) {
    throw new RangeError(`No Indiana general election found before ${date}`);
  }
  return latest;
}

/**
 * G = the latest general election before R. Attributable when P ≤ G (the window straddles the
 * election) or R ≤ G + 1 + TURNOVER_GRACE_DAYS.
 */
export function isElectionAttributable(window: ObservationWindow): {
  readonly attributable: boolean;
  readonly electionOn: string;
} {
  const electionOn = latestGeneralElectionBefore(window.observedOn);
  const straddles = window.previousObservedOn !== null && window.previousObservedOn <= electionOn;
  const withinGrace = window.observedOn <= addDays(electionOn, 1 + TURNOVER_GRACE_DAYS);
  return { attributable: straddles || withinGrace, electionOn };
}

/**
 * Start of a newly observed seat:
 *  - first sync (P null): max(S′, G + 1) capped at R, 'initial-lower-bound' (exact for everyone seated
 *    at the session start or the election; early only for members appointed mid-session);
 *  - election-attributable: G + 1, 'general-election';
 *  - otherwise (a mid-term change first seen in (P, R]): R, 'run-date'.
 */
export function deriveTermStart(window: ObservationWindow): DerivedTermDate {
  const { attributable, electionOn } = isElectionAttributable(window);
  const dayAfterElection = addDays(electionOn, 1);
  if (window.previousObservedOn === null) {
    const lowerBound =
      window.latestStartedSessionStartOn === null
        ? dayAfterElection
        : maxDate(window.latestStartedSessionStartOn, dayAfterElection);
    return { date: minDate(lowerBound, window.observedOn), basis: 'initial-lower-bound' };
  }
  if (attributable) {
    return { date: minDate(dayAfterElection, window.observedOn), basis: 'general-election' };
  }
  return { date: window.observedOn, basis: 'run-date' };
}

/**
 * Inclusive last day of a seat that vanished or changed:
 *  - election-attributable and the term started on or before G: G, 'general-election';
 *  - otherwise: R − 1, 'run-date' (the latest day the member may have served).
 * Never earlier than the term's own start_on.
 */
export function deriveTermEnd(window: ObservationWindow, termStartOn: string): DerivedTermDate {
  const { attributable, electionOn } = isElectionAttributable(window);
  if (attributable && termStartOn <= electionOn) {
    return { date: electionOn, basis: 'general-election' };
  }
  return { date: maxDate(addDays(window.observedOn, -1), termStartOn), basis: 'run-date' };
}
