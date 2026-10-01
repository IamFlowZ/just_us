/** Pure arithmetic on 'YYYY-MM-DD' calendar dates and Indiana-local dates of instants. */
import { INDIANA_TIME_ZONE } from '../constants.js';

const ISO_DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const MILLISECONDS_PER_DAY = 86_400_000;
const ISO_DATE_LENGTH = 'YYYY-MM-DD'.length;

/** True for a real calendar date written 'YYYY-MM-DD'. */
export function isIsoDate(value: string): boolean {
  const match = ISO_DATE_PATTERN.exec(value);
  if (match === null) {
    return false;
  }
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, ISO_DATE_LENGTH) === value;
}

function toUtcMidnight(date: string): number {
  if (!isIsoDate(date)) {
    throw new RangeError(`Expected a YYYY-MM-DD calendar date, got "${date}"`);
  }
  return Date.parse(`${date}T00:00:00Z`);
}

/** `date` plus `days` (negative to subtract). */
export function addDays(date: string, days: number): string {
  return new Date(toUtcMidnight(date) + days * MILLISECONDS_PER_DAY)
    .toISOString()
    .slice(0, ISO_DATE_LENGTH);
}

/** The later of two dates. */
export function maxDate(left: string, right: string): string {
  return left >= right ? left : right;
}

/** The earlier of two dates. */
export function minDate(left: string, right: string): string {
  return left <= right ? left : right;
}

const INDIANA_DATE_FORMAT = new Intl.DateTimeFormat('en-CA', {
  timeZone: INDIANA_TIME_ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

/** The Indiana-local calendar date of an instant ('2026-09-21T02:00:00Z' → '2026-09-20'). */
export function toIndianaLocalDate(instant: Date): string {
  if (Number.isNaN(instant.getTime())) {
    throw new RangeError('toIndianaLocalDate: invalid Date');
  }
  const parts = INDIANA_DATE_FORMAT.formatToParts(instant);
  const partValue = (type: Intl.DateTimeFormatPartTypes): string =>
    parts.find((part) => part.type === type)?.value ?? '';
  return `${partValue('year')}-${partValue('month')}-${partValue('day')}`;
}
