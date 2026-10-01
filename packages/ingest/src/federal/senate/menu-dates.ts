import { err, ok, type Result } from '@just-us/shared';

/** Month abbreviations as the vote menu prints them ('24-Sep'). */
export const MENU_MONTH_ABBREVIATIONS = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
] as const;

/** Widened for indexOf over arbitrary source text. */
const MONTH_ABBREVIATION_LIST: readonly string[] = MENU_MONTH_ABBREVIATIONS;
const DIGITS_ONLY = /^\d+$/;
const MENU_DAY_MONTH = /^(\d{1,2})-([A-Za-z]+)$/;
const PADDED_WIDTH = 2;

/**
 * '00244' | '244' → 244. The boundary schema already guarantees digits; anything else, and 0,
 * throw RangeError (an impossible state).
 */
export function parseVoteNumber(digitsText: string): number {
  if (!DIGITS_ONLY.test(digitsText)) {
    throw new RangeError(`Not a vote number: "${digitsText}"`);
  }
  const voteNumber = Number(digitsText);
  if (!Number.isSafeInteger(voteNumber) || voteNumber < 1) {
    throw new RangeError(`Vote numbers start at 1, got "${digitsText}"`);
  }
  return voteNumber;
}

/** A menu entry's number and its year-less date. */
export interface MenuDayMonth {
  readonly voteNumber: number;
  /** '24-Sep' */
  readonly dayMonth: string;
}

/** Why a menu date could not be given a year. */
export interface MenuDateError {
  readonly voteNumber: number;
  readonly dayMonth: string;
  readonly reason: 'unknown-month' | 'invalid-calendar-date';
}

function pad(value: number): string {
  return String(value).padStart(PADDED_WIDTH, '0');
}

/**
 * Gives each 'DD-Mon' menu date its year. Walks the entries in ascending vote-number order starting
 * at `firstYear` (= sessionYear(congress, session)); each time the month is lower than the previous
 * entry's month the year is incremented. Vote numbers are chronological within a session, so a
 * drop in month means the session ran past December (116-2: 00290 '30-Dec' → 2020-12-30, then
 * 00291 '01-Jan' → 2021-01-01). Every result must be a real date ('29-Feb' in 2025 → Err).
 */
export function assignMenuVoteDates(
  entries: readonly MenuDayMonth[],
  firstYear: number,
): Result<ReadonlyMap<number, string>, MenuDateError> {
  const ascending = entries.toSorted((left, right) => left.voteNumber - right.voteNumber);
  const dates = new Map<number, string>();
  let year = firstYear;
  let previousMonthIndex = -1;
  for (const entry of ascending) {
    const match = MENU_DAY_MONTH.exec(entry.dayMonth);
    if (match === null) {
      return err({ ...entry, reason: 'invalid-calendar-date' });
    }
    const [, dayText, monthText] = match;
    const monthIndex = MONTH_ABBREVIATION_LIST.indexOf(monthText ?? '');
    if (monthIndex < 0) {
      return err({ ...entry, reason: 'unknown-month' });
    }
    if (monthIndex < previousMonthIndex) {
      year += 1;
    }
    previousMonthIndex = monthIndex;
    const day = Number(dayText);
    const probe = new Date(Date.UTC(year, monthIndex, day));
    if (probe.getUTCMonth() !== monthIndex || probe.getUTCDate() !== day) {
      return err({ ...entry, reason: 'invalid-calendar-date' });
    }
    dates.set(entry.voteNumber, `${year}-${pad(monthIndex + 1)}-${pad(day)}`);
  }
  return ok(dates);
}
