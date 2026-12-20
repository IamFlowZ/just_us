/**
 * Name order for the legislators index (M2-15 §3.2, Gate 1 Q6): by family name, the way a reader
 * scans a list for a name they know. Pure.
 *
 * Byte-identical rebuilds also depend on the ICU version: Intl.Collator's tables come from the ICU
 * that Node ships, so a Node upgrade can reorder names the collator ranks differently (the build
 * image pins Node, so a release only changes order when that pin moves).
 */
import type { LegislatorPageView } from '../read-models/legislator-page-view.js';

/** The fields name order reads. */
export type NameOrderFields = Pick<LegislatorPageView, 'familyName' | 'displayName' | 'slug'>;

// Base sensitivity ignores case and accents ("DeLaney" = "delaney", "André" = "Andre"), so mixed-case
// particles sort where a reader expects: Deery < DeLaney < DeVon. Built once: construction is costly.
const NAME_COLLATOR = new Intl.Collator('en', { sensitivity: 'base' });

/** Code-unit order: the final tie-break, so the order is total even where the collator says equal. */
function compareCodeUnits(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

/**
 * Family name (the display name when it is null) by Intl.Collator('en', { sensitivity: 'base' }),
 * then display name by the same collator, then slug by code unit, so the order is total and a
 * rebuild is byte-identical. VanNatter sorts under V, O'Brien under O, "Garcia Wilburn" under G.
 */
export function compareLegislatorsByName(left: NameOrderFields, right: NameOrderFields): number {
  return (
    NAME_COLLATOR.compare(
      left.familyName ?? left.displayName,
      right.familyName ?? right.displayName,
    ) ||
    NAME_COLLATOR.compare(left.displayName, right.displayName) ||
    compareCodeUnits(left.displayName, right.displayName) ||
    compareCodeUnits(left.slug, right.slug)
  );
}
