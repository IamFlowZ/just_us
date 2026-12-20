/**
 * The build's calendar date in Indiana. Whether a legislator is serving, incoming or former depends
 * on the day, so a build is a pure function of its database snapshot plus this date (M2-06 §6.2).
 */
import { DISPLAY_TIME_ZONE } from './calendar-dates.js';
import type { IsoDate } from './read-models/view-primitives.js';

const INDIANA_DATE_PARTS = new Intl.DateTimeFormat('en-US', {
  timeZone: DISPLAY_TIME_ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

/**
 * 'YYYY-MM-DD' of `now` in Indiana (formatToParts, never toISOString, which is the UTC day).
 * Throws RangeError on an invalid Date (a programmer error).
 */
export function todayInIndiana(now: Date): IsoDate {
  if (Number.isNaN(now.getTime())) {
    throw new RangeError('todayInIndiana needs a valid Date');
  }
  const parts = INDIANA_DATE_PARTS.formatToParts(now);
  const part = (type: 'year' | 'month' | 'day'): string => {
    const found = parts.find((candidate) => candidate.type === type);
    if (found === undefined) {
      throw new Error(`impossible: Intl.DateTimeFormat gave no ${type} part`);
    }
    return found.value;
  };
  return `${part('year')}-${part('month')}-${part('day')}`;
}
