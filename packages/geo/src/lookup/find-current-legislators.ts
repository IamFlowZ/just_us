/**
 * Who holds each district on a date, read from `terms`. SELECT only; removed terms are hidden.
 */
import { type DatabaseExecutor, legislators, notRemoved, terms } from '@just-us/db';
import { and, desc, eq, gte, inArray, isNull, lte, or, sql } from 'drizzle-orm';
import type { CurrentLegislator } from './assemble-legislator-lookup.js';

const CALENDAR_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

/** Throws RangeError unless `value` is a real 'YYYY-MM-DD' date (a programmer error). */
export function assertCalendarDate(value: string, name: string): void {
  const epochMs = CALENDAR_DATE_PATTERN.test(value) ? Date.parse(`${value}T00:00:00Z`) : Number.NaN;
  // Round-tripping rejects dates JavaScript would roll over, such as 2026-02-30.
  const isCalendarDate =
    Number.isFinite(epochMs) && new Date(epochMs).toISOString().startsWith(value);
  if (!isCalendarDate) {
    throw new RangeError(
      `${name} must be a 'YYYY-MM-DD' calendar date, got ${JSON.stringify(value)}`,
    );
  }
}

/**
 * One SELECT over terms ⋈ legislators: start_on ≤ asOfDate ≤ coalesce(end_on, ∞), because end_on
 * is the inclusive last day in office (docs/design/schema.md). Removed terms are excluded
 * (notRemoved). legislators.is_active is deliberately not filtered: "current" means "via terms",
 * and a disagreement between the two should show, not be hidden. Keyed by district id; a district
 * with no current term is absent from the map.
 */
export async function findCurrentLegislators(
  db: DatabaseExecutor,
  districtIds: ReadonlyArray<string>,
  asOfDate: string,
): Promise<ReadonlyMap<string, ReadonlyArray<CurrentLegislator>>> {
  assertCalendarDate(asOfDate, 'asOfDate');
  if (districtIds.length === 0) {
    return new Map();
  }
  const rows = await db
    .select({
      districtId: terms.districtId,
      legislatorId: legislators.id,
      slug: legislators.slug,
      displayName: legislators.displayName,
      party: sql<string | null>`coalesce(${terms.party}, ${legislators.party})`,
      level: legislators.level,
      chamber: terms.chamber,
      termStartOn: terms.startOn,
      termEndOn: terms.endOn,
    })
    .from(terms)
    .innerJoin(legislators, eq(legislators.id, terms.legislatorId))
    .where(
      and(
        inArray(terms.districtId, [...districtIds]),
        lte(terms.startOn, asOfDate),
        or(isNull(terms.endOn), gte(terms.endOn, asOfDate)),
        notRemoved(terms),
      ),
    )
    .orderBy(terms.districtId, desc(terms.startOn), legislators.displayName);

  const grouped = new Map<string, CurrentLegislator[]>();
  for (const { districtId, ...legislator } of rows) {
    const current: CurrentLegislator = Object.freeze(legislator);
    grouped.set(districtId, [...(grouped.get(districtId) ?? []), current]);
  }
  return grouped;
}
