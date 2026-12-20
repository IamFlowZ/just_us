/**
 * Which summaries count as official text, and their order. The SQL filter (B4), the comparator and
 * the tests all read OFFICIAL_SUMMARY_GENERATORS, so the rule has one home.
 */
import type { SummaryGenerator } from '@just-us/db';
import { z } from 'zod';
import type { OfficialSummaryCandidate } from './bill-page-view.js';
import { ISO_DATE_PATTERN, parseStoredJson } from './stored-json.js';
import type { IsoDate } from './view-primitives.js';

/** The generators whose text is official: CRS (federal) and LSA digests (Indiana). */
export const OFFICIAL_SUMMARY_GENERATORS = [
  'crs',
  'lsa',
] as const satisfies readonly SummaryGenerator[];

/** CRS `structured`: the recorded shape keeps actionDate, actionDesc, updateDate, versionCode, source. */
export const crsStructuredSchema = z.object({ actionDate: z.string().regex(ISO_DATE_PATTERN) });

/** structured.actionDate of a crs row. Throws WebStoredDataInvalidError naming the bill and version. */
export function parseCrsActionDate(structured: unknown, naturalKey: string): IsoDate {
  return parseStoredJson(crsStructuredSchema, structured, {
    table: 'summaries',
    naturalKey,
    column: "structured->'actionDate'",
  }).actionDate;
}

function compareDescendingNullsLast(left: string | null, right: string | null): number {
  if (left === right) {
    return 0;
  }
  if (left === null) {
    return 1;
  }
  if (right === null) {
    return -1;
  }
  return left < right ? 1 : -1;
}

function compareCodeUnits(left: string, right: string): number {
  if (left === right) {
    return 0;
  }
  return left < right ? -1 : 1;
}

/**
 * Best first: crsActionDate desc (nulls last), generatedAt desc, versionSequence desc,
 * versionSourceKey asc. The last two keys only make the order total. ISO strings compare
 * chronologically as text. M2-07's selectOfficialSummary takes [0]; otherSummaryCount = length − 1.
 */
export function compareOfficialSummaryCandidates(
  left: OfficialSummaryCandidate,
  right: OfficialSummaryCandidate,
): number {
  return (
    compareDescendingNullsLast(left.crsActionDate, right.crsActionDate) ||
    compareDescendingNullsLast(left.generatedAt, right.generatedAt) ||
    right.versionSequence - left.versionSequence ||
    compareCodeUnits(left.versionSourceKey, right.versionSourceKey)
  );
}
