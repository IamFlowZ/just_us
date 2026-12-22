/**
 * "In this seat since" across contiguous same-seat terms (M2-23). Stored terms stay one per Congress
 * or Indiana role; only the display chains them. Pure, no I/O.
 */
import type { LegislatorTermView } from './read-models/legislator-page-view.js';
import type { IsoDate } from './read-models/view-primitives.js';

const ISO_DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const ISO_DATE_LENGTH = 10;

/**
 * The identity of a seat for chaining terms: chamber plus district code. Enough while every seeded
 * district is cycle 2022 (federal 118th-122nd Congress; R§Q2). When a second cycle is seeded, add the
 * district id or cycle to LegislatorTermView and to this key. This is the only line that changes.
 */
export function seatKeyOf(term: Pick<LegislatorTermView, 'chamber' | 'district'>): string {
  return `${term.chamber}\u0000${term.district.code}`;
}

/**
 * The earliest start of the unbroken run of terms, in the serving term's seat, that ends in the
 * serving term. Pure and total, and independent of input order.
 *
 * Two same-seat terms join the run when the earlier one reaches the day before the later one's start
 * (`end_on + 1 day >= next start_on`; an open end reaches every date). Loaders produce exactly
 * `end_on + 1 day = next start_on`. The same-day and overlapping forms are data anomalies, joined
 * here (the earliest start wins) and not flagged on the page. A gap of one day or more is never
 * bridged. Terms in another chamber or district never join, even when their dates touch, because
 * the federal loader closes a mover's old seat the day before the new one starts.
 *
 * Returns servingTerm.startOn when nothing joins.
 */
export function heldSeatSince(
  terms: readonly LegislatorTermView[],
  servingTerm: LegislatorTermView,
): IsoDate {
  const seat = seatKeyOf(servingTerm);
  // Newest start first: the run start only moves earlier, so one pass suffices. A skipped term ends
  // before the day before the run start; any later move lands on an earlier start, which leaves the
  // skipped term wholly inside the extended run.
  return terms
    .filter((term) => seatKeyOf(term) === seat)
    .toSorted((left, right) =>
      left.startOn < right.startOn ? 1 : left.startOn > right.startOn ? -1 : 0,
    )
    .reduce(
      (runStart, term) =>
        term.startOn < runStart && (term.endOn === null || term.endOn >= dayBefore(runStart))
          ? term.startOn
          : runStart,
      servingTerm.startOn,
    );
}

/**
 * The calendar day before an ISO date, in UTC arithmetic (no time zone involved). Duplicates
 * ingest's federal `dayBefore` on purpose: web does not depend on ingest (design §9 alt D).
 * @throws RangeError on a value that is not a YYYY-MM-DD date (view dates are Postgres `date` values in string mode).
 */
function dayBefore(isoDate: IsoDate): IsoDate {
  const match = ISO_DATE_PATTERN.exec(isoDate);
  if (match === null) {
    throw new RangeError(`not an ISO calendar date: ${JSON.stringify(isoDate)}`);
  }
  const [, year, month, day] = match;
  return new Date(Date.UTC(Number(year), Number(month) - 1, Number(day) - 1))
    .toISOString()
    .slice(0, ISO_DATE_LENGTH);
}
