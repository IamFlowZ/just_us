// TODO(M1-08): consolidate with common/ (M1-04's federal calendar module). The formulas and the
// session-row values must stay byte-equal to M1-04's and to the M1-02 seed row for the 119th.
import { easternCalendarDate } from './eastern-time.js';

/** Sessions within one Congress. */
export const CONGRESS_SESSIONS = [1, 2] as const;
/** 1 | 2. */
export type CongressSession = (typeof CONGRESS_SESSIONS)[number];

/** The 1st Congress convened in 1789; each Congress spans two years. */
const FIRST_CONGRESS_YEAR = 1789;
const YEARS_PER_CONGRESS = 2;
/** Since the 20th Amendment a Congress convenes on January 3. */
const CONVENING_MONTH_DAY = '01-03';
const ORDINAL_SUFFIX_EXCEPTIONS_MIN = 11;
const ORDINAL_SUFFIX_EXCEPTIONS_MAX = 13;
const DECIMAL = 10;
const HUNDRED = 100;
const ORDINAL_SUFFIXES = { 1: 'st', 2: 'nd', 3: 'rd' } as const;

function assertCongress(congress: number): void {
  if (!Number.isInteger(congress) || congress < 1) {
    throw new RangeError(`Not a Congress number: ${congress}`);
  }
}

/** Narrows a number to a {@link CongressSession}. */
export function isCongressSession(value: number): value is CongressSession {
  return value === 1 || value === 2;
}

/** First calendar year of a Congress: 119 → 2025. */
export function congressStartYear(congress: number): number {
  assertCongress(congress);
  return FIRST_CONGRESS_YEAR + YEARS_PER_CONGRESS * (congress - 1);
}

/** The calendar year a session starts in: (119, 2) → 2026; (116, 2) → 2020; (101, 1) → 1989. */
export function sessionYear(congress: number, session: CongressSession): number {
  return congressStartYear(congress) + (session - 1);
}

/** legislative_sessions.start_on for a Congress: 119 → '2025-01-03' (matches the M1-02 seed). */
export function congressStartDate(congress: number): string {
  return `${congressStartYear(congress)}-${CONVENING_MONTH_DAY}`;
}

/** legislative_sessions.end_on for a Congress: 119 → '2027-01-03' (matches the M1-02 seed). */
export function congressEndDate(congress: number): string {
  return `${congressStartYear(congress) + YEARS_PER_CONGRESS}-${CONVENING_MONTH_DAY}`;
}

/** '119th', '101st', '112th': a Congress's ordinal (M1-04's `formatOrdinal` for Congress numbers). */
export function congressOrdinal(congress: number): string {
  assertCongress(congress);
  const lastTwoDigits = congress % HUNDRED;
  const lastDigit = congress % DECIMAL;
  const isTeen =
    lastTwoDigits >= ORDINAL_SUFFIX_EXCEPTIONS_MIN &&
    lastTwoDigits <= ORDINAL_SUFFIX_EXCEPTIONS_MAX;
  const suffix =
    !isTeen && (lastDigit === 1 || lastDigit === 2 || lastDigit === 3)
      ? ORDINAL_SUFFIXES[lastDigit]
      : 'th';
  return `${congress}${suffix}`;
}

/** '119th Congress', '101st Congress', '112th Congress' (legislative_sessions.name). */
export function congressSessionName(congress: number): string {
  return `${congressOrdinal(congress)} Congress`;
}

/** The Congress in session on an instant's Eastern calendar date (a Congress begins on January 3 of an odd year). */
export function congressForDate(instant: Date): number {
  const easternDate = easternCalendarDate(instant);
  const year = Number(easternDate.slice(0, 4));
  const effectiveYear = easternDate.slice(5) < CONVENING_MONTH_DAY ? year - 1 : year;
  return Math.floor((effectiveYear - FIRST_CONGRESS_YEAR) / YEARS_PER_CONGRESS) + 1;
}

/**
 * Sessions of `congress` that have begun by `now`: a past Congress → [1, 2]; the current Congress →
 * [1] before January 3 of its second year, else [1, 2]; a future Congress → [].
 */
export function sessionsToIngest(congress: number, now: Date): readonly CongressSession[] {
  const currentCongress = congressForDate(now);
  if (congress < currentCongress) {
    return CONGRESS_SESSIONS;
  }
  if (congress > currentCongress) {
    return [];
  }
  const secondSessionStart = `${sessionYear(congress, 2)}-${CONVENING_MONTH_DAY}`;
  return easternCalendarDate(now) >= secondSessionStart ? CONGRESS_SESSIONS : [1];
}

/** True when `session` is the newest session of `congress` that has begun by `now`. */
export function isLatestSession(congress: number, session: CongressSession, now: Date): boolean {
  return sessionsToIngest(congress, now).at(-1) === session;
}
