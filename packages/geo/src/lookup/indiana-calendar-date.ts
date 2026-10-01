/**
 * "Today" for the terms lookup: the civil date in Indiana, not in UTC or the server's zone.
 */

/**
 * Indiana's civil date. Twelve counties keep Central time. Their calendar date differs from
 * Indianapolis's only between 23:00 and 24:00 Central, which does not matter at date granularity.
 */
export const INDIANA_CIVIL_TIME_ZONE = 'America/Indiana/Indianapolis' as const;

const INDIANA_DATE_FORMAT = new Intl.DateTimeFormat('en-US', {
  timeZone: INDIANA_CIVIL_TIME_ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

const YEAR_DIGITS = 4;

function partOf(
  parts: ReadonlyArray<Intl.DateTimeFormatPart>,
  type: 'year' | 'month' | 'day',
): string {
  const part = parts.find((candidate) => candidate.type === type);
  if (part === undefined) {
    throw new Error(`Intl.DateTimeFormat returned no ${type} part`);
  }
  return part.value;
}

/**
 * 'YYYY-MM-DD' for the instant in INDIANA_CIVIL_TIME_ZONE, via Intl.DateTimeFormat#formatToParts.
 * Throws RangeError for a non-finite instant (a programmer error).
 */
export function indianaCalendarDate(epochMs: number): string {
  if (!Number.isFinite(epochMs)) {
    throw new RangeError(`indianaCalendarDate needs a finite epoch ms, got ${epochMs}`);
  }
  const parts = INDIANA_DATE_FORMAT.formatToParts(epochMs);
  const year = partOf(parts, 'year').padStart(YEAR_DIGITS, '0');
  return `${year}-${partOf(parts, 'month')}-${partOf(parts, 'day')}`;
}
