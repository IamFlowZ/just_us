/**
 * The official summary block: the provenance guard and the selection (M2-07 §3.4, §4.4). The read
 * model's SQL already returns only current, model-free crs/lsa rows; this module checks every
 * candidate again and throws on any that is not official text for the bill's level, so a wrong
 * predicate stops the build instead of putting generated text on a page. The block is branded: only
 * this module can build one, so the template cannot be handed anything that skipped the guard.
 */
import type { GovernmentLevel, SummaryGenerator } from '@just-us/db';
import { type DisplayDate, toDisplayDate } from '../calendar-dates.js';
import { WebSummaryInvariantError, WebUnofficialSummaryError } from '../errors.js';
import type { OfficialSummaryCandidate } from '../read-models/bill-page-view.js';
import { parseSummaryMarkdown, type SummaryDocument } from './summary-markdown.js';

declare const officialSummaryBrand: unique symbol;

/** Which generators are official text. Exhaustive: a new generator fails `tsc` until classified. */
export const SUMMARY_GENERATOR_PROVENANCE = {
  crs: 'official',
  lsa: 'official',
  llm: 'generated',
  human: 'generated',
} as const satisfies Record<SummaryGenerator, 'official' | 'generated'>;

/** The generator a level's official summary must come from. */
export const OFFICIAL_SUMMARY_GENERATOR_BY_LEVEL = {
  federal: 'crs',
  state: 'lsa',
} as const satisfies Record<GovernmentLevel, SummaryGenerator>;

export type OfficialSummaryBlock = { readonly [officialSummaryBrand]: true } & (
  | {
      readonly kind: 'crs';
      readonly body: SummaryDocument;
      /** The CRS headline (its actionDesc), e.g. 'Public Law'. */
      readonly versionLabel: string;
      readonly actionDate: DisplayDate | null;
      /** Current CRS summaries on this bill besides the one shown (H.R. 1: 3). */
      readonly otherSummaryCount: number;
    }
  | { readonly kind: 'lsa'; readonly body: SummaryDocument; readonly versionName: string }
  | { readonly kind: 'none'; readonly level: GovernmentLevel }
);

type UnbrandedBlock =
  | Omit<Extract<OfficialSummaryBlock, { kind: 'crs' }>, typeof officialSummaryBrand>
  | Omit<Extract<OfficialSummaryBlock, { kind: 'lsa' }>, typeof officialSummaryBrand>
  | Omit<Extract<OfficialSummaryBlock, { kind: 'none' }>, typeof officialSummaryBrand>;

/** The one place a block is branded; the brand is type-only, so there is nothing to add at run time. */
function brand(block: UnbrandedBlock): OfficialSummaryBlock {
  return Object.freeze(block) as OfficialSummaryBlock;
}

/** Why a candidate is not official text for the level, or null when it is. */
function provenanceProblem(
  level: GovernmentLevel,
  candidate: OfficialSummaryCandidate,
): string | null {
  if (SUMMARY_GENERATOR_PROVENANCE[candidate.generator] !== 'official') {
    return 'the generator writes generated text';
  }
  if (candidate.generator !== OFFICIAL_SUMMARY_GENERATOR_BY_LEVEL[level]) {
    return `a ${level} bill's official summary comes from ${OFFICIAL_SUMMARY_GENERATOR_BY_LEVEL[level]}`;
  }
  if (candidate.model !== null) {
    return 'a model is recorded on it';
  }
  if (candidate.promptVersion !== null) {
    return 'a prompt version is recorded on it';
  }
  if (!candidate.isCurrent) {
    return 'it is not current';
  }
  return null;
}

/**
 * The guard and the selection. Pure. Every candidate must be official text for the level (generator
 * crs for federal, lsa for Indiana; model and prompt version null; current), else
 * WebUnofficialSummaryError. No candidates → `none`. Candidates arrive ordered best-first (M2-05's
 * compareOfficialSummaryCandidates); this function never re-sorts. crs: candidates[0] and the count
 * of the others. lsa: exactly one, else WebSummaryInvariantError (M2-11).
 */
export function selectOfficialSummary(
  level: GovernmentLevel,
  candidates: readonly OfficialSummaryCandidate[],
  billPath: string,
): OfficialSummaryBlock {
  for (const candidate of candidates) {
    const problem = provenanceProblem(level, candidate);
    if (problem !== null) {
      throw new WebUnofficialSummaryError(billPath, candidate.generator, problem);
    }
  }
  const [best, ...others] = candidates;
  if (best === undefined) {
    return brand({ kind: 'none', level });
  }
  if (best.generator === 'lsa') {
    if (others.length > 0) {
      throw new WebSummaryInvariantError(
        billPath,
        `${candidates.length} current LSA digests; there is at most one per bill`,
      );
    }
    return brand({
      kind: 'lsa',
      body: parseSummaryMarkdown(best.bodyMarkdown),
      versionName: best.versionName,
    });
  }
  return brand({
    kind: 'crs',
    body: parseSummaryMarkdown(best.bodyMarkdown),
    versionLabel: best.headline,
    actionDate: best.crsActionDate === null ? null : toDisplayDate(best.crsActionDate),
    otherSummaryCount: others.length,
  });
}
