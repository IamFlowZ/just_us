// TODO(M1-08): consolidate with common/ (M1-04 owns the shared Eastern-time module; this copy
// implements the M1-05 design §3.3 rule, which M1-04's module must adopt before the merge).

/** senate.gov and the House Clerk print Eastern wall time without a zone. */
export const US_EASTERN_TIME_ZONE = 'America/New_York';

const MS_PER_MINUTE = 60_000;
const MS_PER_DAY = 86_400_000;
const MINUTES_PER_HOUR = 60;
const MAX_HOUR = 23;
const MAX_MINUTE = 59;
const ISO_DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const WALL_CLOCK_PATTERN = /^(\d{2}):(\d{2})$/;
const LONG_OFFSET_PATTERN = /^GMT(?:([+-])(\d{2}):(\d{2}))?$/;

/** One immutable formatter; 'longOffset' yields 'GMT-04:00' / 'GMT-05:00' ('GMT' for zero). */
const OFFSET_FORMATTER = new Intl.DateTimeFormat('en-US', {
  timeZone: US_EASTERN_TIME_ZONE,
  timeZoneName: 'longOffset',
});

/** Calendar parts in New York; 'en-CA' would also work, but parts are explicit and locale-proof. */
const CALENDAR_FORMATTER = new Intl.DateTimeFormat('en-US', {
  timeZone: US_EASTERN_TIME_ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

function readPart(
  parts: readonly Intl.DateTimeFormatPart[],
  type: Intl.DateTimeFormatPartTypes,
): string {
  const part = parts.find((candidate) => candidate.type === type);
  if (part === undefined) {
    throw new Error(`Intl.DateTimeFormat produced no ${type} part for ${US_EASTERN_TIME_ZONE}`);
  }
  return part.value;
}

/**
 * UTC offset of America/New_York in minutes at an instant (−240 in summer, −300 in winter).
 * Throws RangeError for a non-finite instant.
 */
export function easternOffsetMinutesAt(epochMs: number): number {
  if (!Number.isFinite(epochMs)) {
    throw new RangeError(`easternOffsetMinutesAt: not a finite instant: ${epochMs}`);
  }
  const offsetText = readPart(OFFSET_FORMATTER.formatToParts(epochMs), 'timeZoneName');
  const match = LONG_OFFSET_PATTERN.exec(offsetText);
  if (match === null) {
    throw new Error(`Unexpected Intl longOffset value "${offsetText}"`);
  }
  const [, sign, hours, minutes] = match;
  if (sign === undefined || hours === undefined || minutes === undefined) {
    return 0;
  }
  const magnitude = Number(hours) * MINUTES_PER_HOUR + Number(minutes);
  return sign === '-' ? -magnitude : magnitude;
}

/** Epoch ms of `YYYY-MM-DD HH:MM` read as if it were UTC; RangeError on an impossible value. */
function wallTimeAsUtc(date: string, time: string): number {
  const dateMatch = ISO_DATE_PATTERN.exec(date);
  const timeMatch = WALL_CLOCK_PATTERN.exec(time);
  if (dateMatch === null || timeMatch === null) {
    throw new RangeError(`Expected 'YYYY-MM-DD' and 'HH:MM', got '${date}' '${time}'`);
  }
  const [, year, month, day] = dateMatch.map(Number);
  const [, hour, minute] = timeMatch.map(Number);
  if (
    year === undefined ||
    month === undefined ||
    day === undefined ||
    hour === undefined ||
    minute === undefined ||
    hour > MAX_HOUR ||
    minute > MAX_MINUTE
  ) {
    throw new RangeError(`Not a wall-clock time: '${date}' '${time}'`);
  }
  const epochMs = Date.UTC(year, month - 1, day, hour, minute);
  const check = new Date(epochMs);
  if (check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) {
    throw new RangeError(`Not a calendar date: '${date}'`);
  }
  return epochMs;
}

/**
 * Eastern wall time ('YYYY-MM-DD', 'HH:MM' on a 24-hour clock) → instant, using Temporal's
 * 'compatible' disambiguation (RFC 5545 agrees):
 *   - one valid offset → that instant;
 *   - the fall-back hour (01:00–01:59, first Sunday of November) is ambiguous → the EARLIER
 *     instant (EDT);
 *   - the spring-forward gap (02:00–02:59, second Sunday of March) does not exist → the offset in
 *     force BEFORE the gap, which moves the wall time forward by the gap (02:30 → 03:30 EDT).
 * The ±1-day probes work because New York changes offset at most once in any 48 h. Only Date.UTC
 * and an Intl formatter with an explicit timeZone are used, so the host TZ never matters.
 *
 * @throws RangeError for a malformed or impossible date or time (a programmer error: callers
 * validate source text first).
 */
export function easternWallTimeToInstant(date: string, time: string): Date {
  const wallAsUtc = wallTimeAsUtc(date, time);
  const offsetBefore = easternOffsetMinutesAt(wallAsUtc - MS_PER_DAY);
  const offsetAfter = easternOffsetMinutesAt(wallAsUtc + MS_PER_DAY);
  const candidateOffsets =
    offsetBefore === offsetAfter ? [offsetBefore] : [offsetBefore, offsetAfter];
  const validInstants = candidateOffsets
    .map((offset) => ({ offset, instant: wallAsUtc - offset * MS_PER_MINUTE }))
    .filter(({ offset, instant }) => easternOffsetMinutesAt(instant) === offset)
    .map(({ instant }) => instant);
  if (validInstants.length === 0) {
    // Spring-forward gap: interpret with the offset in force before the gap.
    return new Date(wallAsUtc - offsetBefore * MS_PER_MINUTE);
  }
  return new Date(Math.min(...validInstants));
}

/** The America/New_York calendar date of an instant, 'YYYY-MM-DD'. RangeError for an invalid Date. */
export function easternCalendarDate(instant: Date): string {
  if (Number.isNaN(instant.getTime())) {
    throw new RangeError('easternCalendarDate: invalid Date');
  }
  const parts = CALENDAR_FORMATTER.formatToParts(instant);
  return `${readPart(parts, 'year')}-${readPart(parts, 'month')}-${readPart(parts, 'day')}`;
}

/** Eastern midnight at the start of `date` ('YYYY-MM-DD'): the watermark hold for a vote on that day. */
export function easternStartOfDay(date: string): Date {
  return easternWallTimeToInstant(date, '00:00');
}
