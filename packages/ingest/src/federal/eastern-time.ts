/**
 * US Eastern time without a dependency: Intl with the Node ICU tz database. Congress.gov, the House
 * Clerk and senate.gov print Eastern wall times; the database stores instants and Eastern calendar
 * dates. Only `Date.UTC` and formatters with an explicit time zone are used, so the host's TZ never
 * matters. Pure.
 */

/** The legislative time zone. */
export const US_EASTERN_TIME_ZONE = 'America/New_York';

const MS_PER_MINUTE = 60_000;
const MS_PER_DAY = 86_400_000;
const MINUTES_PER_HOUR = 60;
const LAST_HOUR = 23;
const LAST_MINUTE = 59;
const LAST_SECOND = 59;

const CALENDAR_DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const WALL_TIME_PATTERN = /^(\d{2}):(\d{2})(?::(\d{2}))?$/;
/** 'GMT-04:00' | 'GMT+05:30' | 'GMT' (zero offset). */
const LONG_OFFSET_PATTERN = /^GMT(?:([+-])(\d{2}):(\d{2}))?$/;
const CLERK_ACTION_DATE_PATTERN = /^(\d{1,2})-([A-Za-z]{3})-(\d{4})$/;
const MONTH_ABBREVIATIONS = [
  'jan',
  'feb',
  'mar',
  'apr',
  'may',
  'jun',
  'jul',
  'aug',
  'sep',
  'oct',
  'nov',
  'dec',
] as const;
/** The same abbreviations, widened so `indexOf` accepts any string. */
const MONTH_ABBREVIATION_LIST: readonly string[] = MONTH_ABBREVIATIONS;

/** One immutable formatter; 'longOffset' yields 'GMT-04:00' / 'GMT-05:00'. */
const OFFSET_FORMATTER = new Intl.DateTimeFormat('en-US', {
  timeZone: US_EASTERN_TIME_ZONE,
  timeZoneName: 'longOffset',
});
const CALENDAR_DATE_FORMATTER = new Intl.DateTimeFormat('en-US', {
  timeZone: US_EASTERN_TIME_ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

interface CalendarDateParts {
  readonly year: number;
  readonly month: number;
  readonly day: number;
}

interface WallTimeParts {
  readonly hour: number;
  readonly minute: number;
  readonly second: number;
}

function parseCalendarDateParts(date: string): CalendarDateParts | undefined {
  const match = CALENDAR_DATE_PATTERN.exec(date);
  if (match === null) {
    return undefined;
  }
  const [, yearText = '', monthText = '', dayText = ''] = match;
  const parts = { year: Number(yearText), month: Number(monthText), day: Number(dayText) };
  // Round-trip through Date.UTC so '2026-02-30' is rejected rather than rolled over.
  const probe = new Date(Date.UTC(parts.year, parts.month - 1, parts.day));
  const roundTrips =
    probe.getUTCFullYear() === parts.year &&
    probe.getUTCMonth() === parts.month - 1 &&
    probe.getUTCDate() === parts.day;
  return roundTrips ? parts : undefined;
}

function parseWallTimeParts(time: string): WallTimeParts | undefined {
  const match = WALL_TIME_PATTERN.exec(time);
  if (match === null) {
    return undefined;
  }
  const [, hourText = '', minuteText = '', secondText = '0'] = match;
  const parts = { hour: Number(hourText), minute: Number(minuteText), second: Number(secondText) };
  const inRange =
    parts.hour <= LAST_HOUR && parts.minute <= LAST_MINUTE && parts.second <= LAST_SECOND;
  return inRange ? parts : undefined;
}

/** True for a real 'YYYY-MM-DD' calendar date. */
export function isCalendarDate(date: string): boolean {
  return parseCalendarDateParts(date) !== undefined;
}

/** True for 'HH:MM' or 'HH:MM:SS' on a 24-hour clock. */
export function isWallTime(time: string): boolean {
  return parseWallTimeParts(time) !== undefined;
}

/**
 * UTC offset of America/New_York in minutes at an instant (−240 in summer, −300 in winter).
 * @throws RangeError for a non-finite instant (it would otherwise format as NaN).
 */
export function easternOffsetMinutesAt(epochMs: number): number {
  if (!Number.isFinite(epochMs)) {
    throw new RangeError(`easternOffsetMinutesAt: not a finite instant: ${epochMs}`);
  }
  const zoneName =
    OFFSET_FORMATTER.formatToParts(new Date(epochMs)).find((part) => part.type === 'timeZoneName')
      ?.value ?? '';
  const match = LONG_OFFSET_PATTERN.exec(zoneName);
  if (match === null) {
    throw new Error(`Unexpected time zone offset "${zoneName}" for ${US_EASTERN_TIME_ZONE}`);
  }
  const [, sign, hours, minutes] = match;
  if (sign === undefined || hours === undefined || minutes === undefined) {
    return 0;
  }
  const magnitude = Number(hours) * MINUTES_PER_HOUR + Number(minutes);
  return sign === '-' ? -magnitude : magnitude;
}

/**
 * Eastern wall time ('YYYY-MM-DD', 'HH:MM' or 'HH:MM:SS') → instant, with Temporal's 'compatible'
 * disambiguation (M1-05 §3.3):
 *   wallAsUtc = Date.UTC(y, m − 1, d, h, min, s)
 *   offsets   = { offset(wallAsUtc − 1 day), offset(wallAsUtc + 1 day) }
 *   valid     = { wallAsUtc − o·60 000 : o ∈ offsets, offset(that instant) = o }
 *   one valid instant → it; two (the fall-back hour) → the earlier (EDT); none (the spring-forward
 *   gap) → the offset in force before the gap, which moves the wall time forward (02:30 → 03:30 EDT).
 * New York changes offset at most once in 48 h, so the ±1-day probes see both sides of a change.
 * Throws RangeError for an invalid date or time (callers validate source strings first).
 */
export function easternWallTimeToInstant(date: string, time: string): Date {
  const dateParts = parseCalendarDateParts(date);
  const timeParts = parseWallTimeParts(time);
  if (dateParts === undefined || timeParts === undefined) {
    throw new RangeError(`Invalid Eastern wall time "${date} ${time}"`);
  }
  const wallAsUtc = Date.UTC(
    dateParts.year,
    dateParts.month - 1,
    dateParts.day,
    timeParts.hour,
    timeParts.minute,
    timeParts.second,
  );
  const offsetBefore = easternOffsetMinutesAt(wallAsUtc - MS_PER_DAY);
  const offsetAfter = easternOffsetMinutesAt(wallAsUtc + MS_PER_DAY);
  const offsets = offsetBefore === offsetAfter ? [offsetBefore] : [offsetBefore, offsetAfter];
  const valid = offsets
    .map((offset) => wallAsUtc - offset * MS_PER_MINUTE)
    .filter((instant, index) => easternOffsetMinutesAt(instant) === offsets[index]);
  if (valid.length === 0) {
    return new Date(wallAsUtc - offsetBefore * MS_PER_MINUTE);
  }
  return new Date(Math.min(...valid));
}

/**
 * The America/New_York calendar date of an instant, 'YYYY-MM-DD'.
 * @throws RangeError for an invalid Date (fail fast rather than format 'NaN-NaN-NaN').
 */
export function easternCalendarDate(instant: Date): string {
  if (Number.isNaN(instant.getTime())) {
    throw new RangeError('easternCalendarDate: invalid Date');
  }
  const parts = CALENDAR_DATE_FORMATTER.formatToParts(instant);
  const partValue = (type: Intl.DateTimeFormatPartTypes): string =>
    parts.find((part) => part.type === type)?.value ?? '';
  return `${partValue('year')}-${partValue('month')}-${partValue('day')}`;
}

/**
 * Eastern midnight at the start of `date` ('YYYY-MM-DD'): the watermark hold for a vote on that day.
 * @throws RangeError for an invalid date.
 */
export function easternStartOfDay(date: string): Date {
  return easternWallTimeToInstant(date, '00:00');
}

/** Clerk `action-date` '15-Sep-2026' → '2026-09-15'; undefined for anything else. */
export function parseClerkActionDate(value: string): string | undefined {
  const match = CLERK_ACTION_DATE_PATTERN.exec(value.trim());
  if (match === null) {
    return undefined;
  }
  const [, dayText = '', monthText = '', yearText = ''] = match;
  const monthIndex = MONTH_ABBREVIATION_LIST.indexOf(monthText.toLowerCase());
  if (monthIndex === -1) {
    return undefined;
  }
  const date = `${yearText}-${String(monthIndex + 1).padStart(2, '0')}-${dayText.padStart(2, '0')}`;
  return isCalendarDate(date) ? date : undefined;
}

/** 'YYYY-MM-DD' → that day's 00:00 UTC (list-level date-only update dates become instants). */
export function utcMidnight(date: string): Date {
  const parts = parseCalendarDateParts(date);
  if (parts === undefined) {
    throw new RangeError(`Invalid calendar date "${date}"`);
  }
  return new Date(Date.UTC(parts.year, parts.month - 1, parts.day));
}

/** `date` plus `days` calendar days (negative moves back). */
export function addCalendarDays(date: string, days: number): string {
  return new Date(utcMidnight(date).getTime() + days * MS_PER_DAY).toISOString().slice(0, 10);
}
