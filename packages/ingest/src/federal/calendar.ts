/**
 * The congressional calendar: which congress a date falls in, when congresses and sessions start
 * and end, and the term-date convention of docs/design/schema.md. Pure.
 */
import { addCalendarDays, easternCalendarDate } from './eastern-time.js';
import { formatOrdinal } from './ordinal.js';

/** A congress has two regular sessions. */
export const CONGRESS_SESSIONS = [1, 2] as const;
/** 1 | 2 */
export type CongressSession = (typeof CONGRESS_SESSIONS)[number];

/** Narrows a number to a {@link CongressSession}. */
export function isCongressSession(value: number): value is CongressSession {
  return value === 1 || value === 2;
}

/** `house-vote` coverage starts with the 117th Congress (ChangeLog, April 2026). */
export const EARLIEST_HOUSE_VOTE_CONGRESS = 117;
/** The 1st Congress began in 1789; each lasts two years and convenes on January 3. */
const FIRST_CONGRESS_YEAR = 1789;
const YEARS_PER_CONGRESS = 2;
const CONGRESS_START_MONTH_DAY = '01-03';
const TERM_END_MONTH_DAY = '01-02';

/**
 * District map cycles we have rows for: `districts.cycle` of the maps each congress sits under.
 * The 2021 maps (cycle '2022') cover the 118th through the 122nd; the 2030 census redraws them.
 */
const DISTRICT_CYCLES = [
  { firstCongress: 118, lastCongress: 122, cycle: '2022' },
] as const satisfies ReadonlyArray<{
  readonly firstCongress: number;
  readonly lastCongress: number;
  readonly cycle: string;
}>;

/** The calendar day before `date`: '2027-01-03' → '2027-01-02' (closing a term when its successor starts). */
export function dayBefore(date: string): string {
  return addCalendarDays(date, -1);
}

/**
 * 119 → 2025: the year a congress convenes.
 * @throws RangeError for anything but a positive integer (a programmer error).
 */
export function congressStartYear(congress: number): number {
  if (!Number.isInteger(congress) || congress < 1) {
    throw new RangeError(`Not a Congress number: ${congress}`);
  }
  return FIRST_CONGRESS_YEAR + YEARS_PER_CONGRESS * (congress - 1);
}

/** 119 → '2025-01-03' (matches the M1-02 session seed). */
export function congressStartDate(congress: number): string {
  return `${congressStartYear(congress)}-${CONGRESS_START_MONTH_DAY}`;
}

/**
 * 119 → '2027-01-03': `legislative_sessions.end_on`, byte-equal to the M1-02 seed row (sessions are
 * not under the inclusive terms convention; a different value would make seed and ingest overwrite
 * each other).
 */
export function congressEndDate(congress: number): string {
  return congressStartDate(congress + 1);
}

/** Inclusive last day of a congress, the day before the next convenes: 119 → '2027-01-02'. */
export function congressLastDay(congress: number): string {
  return dayBefore(congressStartDate(congress + 1));
}

/** 119 → '119th Congress'. */
export function congressSessionName(congress: number): string {
  return `${formatOrdinal(congress)} Congress`;
}

/** The congress in session on an instant's Eastern calendar date (a congress begins Jan 3 of an odd year). */
export function congressForDate(instant: Date): number {
  const date = easternCalendarDate(instant);
  const year = Number(date.slice(0, 4));
  const yearsSinceFirst = year - FIRST_CONGRESS_YEAR;
  const congress = Math.floor(yearsSinceFirst / YEARS_PER_CONGRESS) + 1;
  const isConveningYear = yearsSinceFirst % YEARS_PER_CONGRESS === 0;
  return isConveningYear && date < congressStartDate(congress) ? congress - 1 : congress;
}

/** (119, 2) → 2026: the calendar year of a session (Clerk roll-call URLs are per year). */
export function sessionYear(congress: number, session: CongressSession): number {
  return congressStartYear(congress) + (session - 1);
}

/**
 * Sessions to ingest: a past congress → [1, 2]; the current congress → [1] before January 3 of its
 * second year, else [1, 2]; a future congress → [].
 */
export function sessionsToIngest(congress: number, now: Date): readonly CongressSession[] {
  const current = congressForDate(now);
  if (congress > current) {
    return [];
  }
  if (congress < current) {
    return CONGRESS_SESSIONS;
  }
  const secondSessionStart = `${sessionYear(congress, 2)}-${CONGRESS_START_MONTH_DAY}`;
  return easternCalendarDate(now) < secondSessionStart ? [1] : CONGRESS_SESSIONS;
}

/** True when `session` is the newest session of `congress` that has begun by `now`. */
export function isLatestSession(congress: number, session: CongressSession, now: Date): boolean {
  return sessionsToIngest(congress, now).at(-1) === session;
}

/** Congress → the `districts.cycle` whose maps it sits under; undefined when unseeded. */
export function districtCycleForCongress(congress: number): string | undefined {
  return DISTRICT_CYCLES.find(
    (entry) => congress >= entry.firstCongress && congress <= entry.lastCongress,
  )?.cycle;
}

/**
 * `terms.start_on` from Congress.gov's year-only term: January 3 of `startYear` (the day a congress
 * convenes; an approximation for a mid-congress special-election winner).
 */
export function termStartDate(startYear: number): string {
  return `${startYear}-${CONGRESS_START_MONTH_DAY}`;
}

/**
 * `terms.end_on` (inclusive last day in office): null while the member is current or no end year is
 * given, else January 2 of `endYear` (the day before the next congress convenes).
 */
export function termEndDate(input: {
  readonly endYear: number | null | undefined;
  readonly isCurrentMember: boolean;
}): string | null {
  if (input.isCurrentMember || input.endYear === null || input.endYear === undefined) {
    return null;
  }
  return `${input.endYear}-${TERM_END_MONTH_DAY}`;
}

/** `terms.source_ref` of a Congress.gov term: 'congress:119'. */
export function congressTermSourceRef(congress: number): string {
  return `congress:${congress}`;
}

/** The congress a 'congress:119' source ref names, or undefined for any other ref. */
export function congressFromTermSourceRef(sourceRef: string | null): number | undefined {
  const match = sourceRef === null ? null : /^congress:(\d+)$/.exec(sourceRef);
  return match?.[1] === undefined ? undefined : Number(match[1]);
}
