import { err, ok, type Result } from '@just-us/shared';
import { easternWallTimeToInstant } from './support/eastern-time.js';

/** Month names as senate.gov prints them in detail timestamps. */
export const ENGLISH_MONTH_NAMES = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
] as const;

/** A parsed detail timestamp. */
export interface SenateTimestamp {
  /** 'YYYY-MM-DD' exactly as printed (Eastern) → votes.voted_on. */
  readonly calendarDate: string;
  /** → votes.voted_at / votes.source_updated_at. */
  readonly instant: Date;
}

/** Why a timestamp could not be read. */
export const SENATE_TIMESTAMP_ERROR_REASONS = [
  'unrecognized-format',
  'unknown-month',
  'invalid-calendar-date',
  'invalid-clock-time',
] as const;

/** A timestamp that could not be read, with the text that failed. */
export interface SenateTimestampError {
  readonly reason: (typeof SENATE_TIMESTAMP_ERROR_REASONS)[number];
  readonly input: string;
}

/** Widened for indexOf over arbitrary source text. */
const MONTH_NAME_LIST: readonly string[] = ENGLISH_MONTH_NAMES;
const TIMESTAMP_PATTERN = /^([A-Z][a-z]+) (\d{1,2}), (\d{4}), (\d{1,2}):(\d{2}) (AM|PM)$/;
const WHITESPACE_RUN = /\s+/g;
const HOURS_PER_HALF_DAY = 12;
const MAX_MINUTE = 59;
const PADDED_WIDTH = 2;

function pad(value: number): string {
  return String(value).padStart(PADDED_WIDTH, '0');
}

/**
 * 'September 24, 2026,  01:45 PM' → { calendarDate: '2026-09-24', instant: 2026-09-24T17:45:00Z }.
 * Whitespace runs are collapsed first (senate.gov prints two spaces after the year comma). The date
 * must exist ('February 30' fails), the clock is 12-hour (12:05 AM → 00:05, 12:30 PM → 12:30), and
 * the instant is Eastern time with the DST rule of `easternWallTimeToInstant`. `calendarDate` is
 * the printed date, never derived from the instant: 11:30 PM Eastern stays on its own day.
 */
export function parseSenateTimestamp(text: string): Result<SenateTimestamp, SenateTimestampError> {
  const match = TIMESTAMP_PATTERN.exec(text.replace(WHITESPACE_RUN, ' ').trim());
  if (match === null) {
    return err({ reason: 'unrecognized-format', input: text });
  }
  const [, monthName, dayText, yearText, hourText, minuteText, meridiem] = match;
  const monthIndex = MONTH_NAME_LIST.indexOf(monthName ?? '');
  if (monthIndex < 0) {
    return err({ reason: 'unknown-month', input: text });
  }
  const year = Number(yearText);
  const day = Number(dayText);
  const probe = new Date(Date.UTC(year, monthIndex, day));
  if (
    probe.getUTCFullYear() !== year ||
    probe.getUTCMonth() !== monthIndex ||
    probe.getUTCDate() !== day
  ) {
    return err({ reason: 'invalid-calendar-date', input: text });
  }
  const hour12 = Number(hourText);
  const minute = Number(minuteText);
  if (hour12 < 1 || hour12 > HOURS_PER_HALF_DAY || minute > MAX_MINUTE) {
    return err({ reason: 'invalid-clock-time', input: text });
  }
  const hour24 = (hour12 % HOURS_PER_HALF_DAY) + (meridiem === 'PM' ? HOURS_PER_HALF_DAY : 0);
  const calendarDate = `${year}-${pad(monthIndex + 1)}-${pad(day)}`;
  return ok({
    calendarDate,
    instant: easternWallTimeToInstant(calendarDate, `${pad(hour24)}:${pad(minute)}`),
  });
}
