/**
 * CRS summaries (`generator = 'crs'`) inside the bill's transaction: immutable rows, inserted once
 * per (version, input hash), and a safe flip of `is_current` that never takes the slot from an LLM
 * or human summary.
 */
import { type DatabaseExecutor, summaries } from '@just-us/db';
import { and, eq, inArray, ne } from 'drizzle-orm';
import { compareCodeUnits } from '../compare.js';
import type { CrsSummaryDraft } from '../mappers/crs-summary-mapper.js';

/** What reconciling did. */
export interface CrsSummaryReconciliation {
  readonly inserted: number;
  /** Versions whose current CRS row changed. */
  readonly currentChanged: number;
}

const CRS_GENERATOR = 'crs';
const CRS_REVIEW_STATUS = 'auto_approved';

/**
 * 1. Load the summaries on the drafts' versions. 2. Insert each draft whose (version, 'crs',
 * input_sha256) is absent (identical texts on one version are one row, from the highest-ranked draft): `auto_approved`, not current, no model or prompt version. 3. Per version:
 * if a non-CRS summary is current, leave every CRS row non-current (M3 or a human own the slot);
 * otherwise clear `is_current` on the other CRS rows, then set it on the highest-ranked draft (the
 * order `summaries_current_bv_idx` forces). 4. CRS rows no longer in the source stay, non-current.
 */
export async function reconcileCrsSummaries(
  transaction: DatabaseExecutor,
  versionIdsByKey: ReadonlyMap<string, string>,
  drafts: readonly CrsSummaryDraft[],
): Promise<CrsSummaryReconciliation> {
  // Highest rank first: when two summaries share a text on one version (CRS republishes the same
  // text under a new action), the stored row takes the newer one's headline and metadata.
  const attached = drafts
    .flatMap((draft) => {
      const versionId = versionIdsByKey.get(draft.versionSourceKey);
      return versionId === undefined ? [] : [{ draft, versionId }];
    })
    .toSorted((left, right) => compareCodeUnits(right.draft.rank, left.draft.rank));
  if (attached.length === 0) {
    return { inserted: 0, currentChanged: 0 };
  }
  const versionIds = [...new Set(attached.map(({ versionId }) => versionId))];
  const existing = await transaction
    .select({
      id: summaries.id,
      versionId: summaries.billVersionId,
      generator: summaries.generator,
      inputSha256: summaries.inputSha256,
      isCurrent: summaries.isCurrent,
    })
    .from(summaries)
    .where(inArray(summaries.billVersionId, versionIds));
  const crsRowId = (versionId: string, inputSha256: string): string | undefined =>
    existing.find(
      (row) =>
        row.versionId === versionId &&
        row.generator === CRS_GENERATOR &&
        row.inputSha256 === inputSha256,
    )?.id;

  const insertedIds = new Map<string, string>();
  for (const { draft, versionId } of attached) {
    const identity = `${versionId}|${draft.inputSha256}`;
    if (crsRowId(versionId, draft.inputSha256) !== undefined || insertedIds.has(identity)) {
      continue;
    }
    const [row] = await transaction
      .insert(summaries)
      .values({
        billVersionId: versionId,
        generator: CRS_GENERATOR,
        headline: draft.headline,
        bodyMarkdown: draft.bodyMarkdown,
        structured: draft.structured,
        inputSha256: draft.inputSha256,
        generatedAt: draft.generatedAt,
        reviewStatus: CRS_REVIEW_STATUS,
        isCurrent: false,
        model: null,
        promptVersion: null,
      })
      .returning({ id: summaries.id });
    if (row === undefined) {
      throw new Error('summary insert returned no row');
    }
    insertedIds.set(identity, row.id);
  }

  let currentChanged = 0;
  for (const versionId of versionIds) {
    const onVersion = existing.filter((row) => row.versionId === versionId);
    if (onVersion.some((row) => row.generator !== CRS_GENERATOR && row.isCurrent)) {
      continue;
    }
    const best = attached.find((entry) => entry.versionId === versionId);
    if (best === undefined) {
      continue;
    }
    const bestId =
      crsRowId(versionId, best.draft.inputSha256) ??
      insertedIds.get(`${versionId}|${best.draft.inputSha256}`);
    if (bestId === undefined) {
      throw new Error(`CRS summary for version ${versionId} vanished inside its transaction`);
    }
    const currentCrs = onVersion.filter((row) => row.generator === CRS_GENERATOR && row.isCurrent);
    if (currentCrs.length === 1 && currentCrs[0]?.id === bestId) {
      continue;
    }
    await transaction
      .update(summaries)
      .set({ isCurrent: false })
      .where(
        and(
          eq(summaries.billVersionId, versionId),
          eq(summaries.generator, CRS_GENERATOR),
          eq(summaries.isCurrent, true),
          ne(summaries.id, bestId),
        ),
      );
    await transaction.update(summaries).set({ isCurrent: true }).where(eq(summaries.id, bestId));
    currentChanged += 1;
  }
  return { inserted: insertedIds.size, currentChanged };
}
