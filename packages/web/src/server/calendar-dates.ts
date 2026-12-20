/**
 * The one module that turns stored dates and instants into reading text (orchestrator decision on
 * M2-05 §12.5: shared by the legislator, bill and vote pages and the footer). A legislative date
 * (`IsoDate`, a Postgres `date`) names a calendar day, so it is formatted in UTC from midnight and no
 * time zone can shift it. An instant (`IsoInstant`, a `timestamptz`) is formatted in Indiana time,
 * where the readers are.
 */
import type { IsoDate, IsoInstant } from './read-models/view-primitives.js';

/** The time zone instants are shown in: Indiana's (Eastern, observes DST since 2006). */
export const DISPLAY_TIME_ZONE = 'America/Indiana/Indianapolis';

const ISO_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const ISO_INSTANT_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;
/** ICU (Node 20+) puts U+202F NARROW NO-BREAK SPACE before AM/PM; older ICU a plain space. */
const NARROW_NO_BREAK_SPACE = /\u202f/g;

const CALENDAR_DATE_FORMAT = new Intl.DateTimeFormat('en-US', {
  dateStyle: 'long',
  timeZone: 'UTC',
});
const INSTANT_DATE_FORMAT = new Intl.DateTimeFormat('en-US', {
  dateStyle: 'long',
  timeZone: DISPLAY_TIME_ZONE,
});
const INSTANT_TIME_FORMAT = new Intl.DateTimeFormat('en-US', {
  hour: 'numeric',
  minute: '2-digit',
  timeZone: DISPLAY_TIME_ZONE,
});

/** The Date of a calendar day at UTC midnight; RangeError unless `isoDate` is a real day ('2025-02-30' is not). */
function parseCalendarDate(isoDate: IsoDate): Date {
  const midnight = new Date(`${isoDate}T00:00:00.000Z`);
  if (Number.isNaN(midnight.getTime()) || midnight.toISOString().slice(0, 10) !== isoDate) {
    throw new RangeError(`Not a calendar date (YYYY-MM-DD): ${JSON.stringify(isoDate)}`);
  }
  return midnight;
}

/** RangeError unless `instant` is an ISO instant in UTC ('…Z'), as toIsoInstant produces. */
function parseInstant(instant: IsoInstant): Date {
  const parsed = new Date(instant);
  // The round trip of the day catches what Date's parser silently rolls over ('2026-02-30T…').
  if (
    !ISO_INSTANT_PATTERN.test(instant) ||
    Number.isNaN(parsed.getTime()) ||
    parsed.toISOString().slice(0, 10) !== instant.slice(0, 10)
  ) {
    throw new RangeError(
      `Not an ISO instant (YYYY-MM-DDTHH:mm:ss.sssZ): ${JSON.stringify(instant)}`,
    );
  }
  return parsed;
}

/**
 * 'October 1, 2026'. A calendar date ('2026-10-01') is formatted as that day, whatever the host's
 * time zone; an instant ('2026-10-01T03:30:00.000Z') as its day in Indiana (here September 30).
 * Throws RangeError on anything else: callers pass read-model values, so a bad one is a programmer error.
 */
export function formatCalendarDate(value: IsoDate | IsoInstant): string {
  if (ISO_DATE_PATTERN.test(value)) {
    return CALENDAR_DATE_FORMAT.format(parseCalendarDate(value));
  }
  return INSTANT_DATE_FORMAT.format(parseInstant(value));
}

/**
 * '3:34 PM': an instant's time of day in Indiana. The page adds ' Eastern time'. The space before
 * AM/PM is a plain space whatever the ICU version, so copy and tests are stable.
 * Throws RangeError on a string that is not an ISO instant.
 */
export function formatDisplayTime(instant: IsoInstant): string {
  return INSTANT_TIME_FORMAT.format(parseInstant(instant)).replace(NARROW_NO_BREAK_SPACE, ' ');
}

/** A legislative date ready for `<time datetime={iso}>{text}</time>`. */
export interface DisplayDate {
  readonly iso: IsoDate;
  readonly text: string;
}

/** `{ iso: '2025-07-04', text: 'July 4, 2025' }`. Throws RangeError on a string that is not a calendar date. */
export function toDisplayDate(isoDate: IsoDate): DisplayDate {
  if (!ISO_DATE_PATTERN.test(isoDate)) {
    throw new RangeError(`Not a calendar date (YYYY-MM-DD): ${JSON.stringify(isoDate)}`);
  }
  return { iso: isoDate, text: formatCalendarDate(isoDate) };
}
