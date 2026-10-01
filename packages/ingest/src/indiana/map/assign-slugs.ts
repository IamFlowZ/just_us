/** Legislator slugs (public URLs): stable once assigned, unique across every legislator. Pure. */
import type { LegislatorDraft } from './map-person.js';

const OPENSTATES_UUID_PATTERN = /^ocd-person\/([0-9a-f-]+)$/;
const SHORT_ID_LENGTH = 8;
const DASHES = /-/g;

function compareCodeUnits(left: string, right: string): number {
  if (left < right) {
    return -1;
  }
  return left > right ? 1 : 0;
}

function uuidHex(sourceId: string): string {
  return (OPENSTATES_UUID_PATTERN.exec(sourceId)?.[1] ?? sourceId)
    .replace(DASHES, '')
    .toLowerCase();
}

/**
 * Keeps every existing slug (URLs never change); a new person gets their base slug, or
 * `base-<first 8 hex of the person uuid>` when that is taken (by anyone, federal included, or by an
 * earlier draft in this batch; drafts are processed in source-id order, so the outcome is
 * deterministic), or `base-<full uuid hex>` in the unlikely case that is taken too.
 */
export function assignLegislatorSlugs(
  drafts: readonly LegislatorDraft[],
  existingSlugBySourceId: ReadonlyMap<string, string>,
  takenSlugs: ReadonlySet<string>,
): ReadonlyMap<string, string> {
  const taken = new Set(takenSlugs);
  const assigned = new Map<string, string>();
  const ordered = [...drafts].sort((left, right) =>
    compareCodeUnits(left.row.sourceId, right.row.sourceId),
  );
  for (const draft of ordered) {
    const sourceId = draft.row.sourceId;
    const existing = existingSlugBySourceId.get(sourceId);
    if (existing !== undefined) {
      assigned.set(sourceId, existing);
      continue;
    }
    const hex = uuidHex(sourceId);
    const candidates = [
      draft.baseSlug,
      `${draft.baseSlug}-${hex.slice(0, SHORT_ID_LENGTH)}`,
      `${draft.baseSlug}-${hex}`,
    ];
    const slug = candidates.find((candidate) => !taken.has(candidate));
    if (slug === undefined) {
      throw new Error(`No free slug for ${sourceId}: ${candidates.join(', ')} are all taken`);
    }
    taken.add(slug);
    assigned.set(sourceId, slug);
  }
  return assigned;
}
