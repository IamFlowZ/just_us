/**
 * The LSA digest writer for one Indiana bill (M2-11 design §3.4, §4.2), inside the bill's
 * transaction after its advisory lock and its version set. Invariant it maintains: at most one
 * current `lsa` row per bill, on the bill's latest live version. `summaries` rows are immutable and
 * never deleted: a changed digest or a new latest version writes a new row pointing at the previous
 * current one through `supersedes_id`; a digest that vanishes upstream turns the current row
 * non-current, and the same text returning on the same version makes that row current again.
 */
import { billVersions, type DatabaseExecutor, summaries } from '@just-us/db';
import { and, eq, inArray, ne } from 'drizzle-orm';
import type { IndianaBillVersionRow } from '../map/map-bill.js';
import type { IndianaDigestDraft } from '../map/map-digest.js';

/** What reconciling one bill's digest did. */
export const INDIANA_DIGEST_OUTCOMES = [
  /**
   * A new row, now current, with no current lsa row before it: the bill's first digest, and also
   * new text after a retirement or after a ceded run, in which case `supersedes_id` is null
   * (design §4.2 step 7).
   */
  'inserted',
  /** New row (text or latest version changed); the previous current row now non-current. */
  'superseded',
  /** An earlier row with the same (latest version, hash) is current again; no insert. */
  'restored',
  /** The current row already matches; nothing written. */
  'unchanged',
  /** The source has no digest now; the current row is now non-current. */
  'retired',
  /** The source has no digest and nothing was current. */
  'absent',
  /** A digest, but the bill has no live version to attach it to; nothing written. */
  'deferred',
  /** A non-lsa summary holds the version's current slot; the lsa row is stored non-current. */
  'ceded',
  /** Abstracts not provided or ambiguous; nothing touched. */
  'not-provided',
] as const;
/** One of {@link INDIANA_DIGEST_OUTCOMES}. */
export type IndianaDigestOutcome = (typeof INDIANA_DIGEST_OUTCOMES)[number];

/** Arguments of {@link reconcileIndianaDigest}. */
export interface ReconcileIndianaDigestInput {
  readonly billId: string;
  /** version source_key → bill_versions.id, from the version set just written (live versions only). */
  readonly versionIdsByKey: ReadonlyMap<string, string>;
  /** source_key of the incoming version with the highest sequence; null when the bill has none. */
  readonly latestVersionKey: string | null;
  readonly digest: IndianaDigestDraft;
}

const LSA_GENERATOR = 'lsa';
const LSA_REVIEW_STATUS = 'auto_approved';

/** Pure: the sourceKey with the highest `sequence`, or null for no versions. */
export function latestVersionKey(versions: readonly IndianaBillVersionRow[]): string | null {
  const [latest] = versions.toSorted((left, right) => right.sequence - left.sequence);
  return latest?.sourceKey ?? null;
}

interface StoredDigestRow {
  readonly id: string;
  readonly versionId: string | null;
  readonly inputSha256: string;
  readonly isCurrent: boolean;
}

/** Every lsa row of the bill, on any of its versions (removed versions included, on purpose). */
async function readBillDigestRows(
  transaction: DatabaseExecutor,
  billId: string,
): Promise<readonly StoredDigestRow[]> {
  return transaction
    .select({
      id: summaries.id,
      versionId: summaries.billVersionId,
      inputSha256: summaries.inputSha256,
      isCurrent: summaries.isCurrent,
    })
    .from(summaries)
    .innerJoin(billVersions, eq(billVersions.id, summaries.billVersionId))
    .where(and(eq(billVersions.billId, billId), eq(summaries.generator, LSA_GENERATOR)));
}

async function clearCurrent(
  transaction: DatabaseExecutor,
  rowIds: readonly string[],
): Promise<void> {
  if (rowIds.length === 0) {
    return;
  }
  await transaction
    .update(summaries)
    .set({ isCurrent: false })
    .where(inArray(summaries.id, [...rowIds]));
}

async function makeCurrent(transaction: DatabaseExecutor, rowId: string): Promise<void> {
  await transaction.update(summaries).set({ isCurrent: true }).where(eq(summaries.id, rowId));
}

/** True when a summary other than lsa (an LLM or human row) is current on the version. */
async function isSlotHeldByOtherGenerator(
  transaction: DatabaseExecutor,
  versionId: string,
): Promise<boolean> {
  const [held] = await transaction
    .select({ id: summaries.id })
    .from(summaries)
    .where(
      and(
        eq(summaries.billVersionId, versionId),
        eq(summaries.isCurrent, true),
        ne(summaries.generator, LSA_GENERATOR),
      ),
    )
    .limit(1);
  return held !== undefined;
}

async function insertDigestRow(
  transaction: DatabaseExecutor,
  versionId: string,
  digest: Extract<IndianaDigestDraft, { kind: 'digest' }>,
  supersedesId: string | null,
): Promise<string> {
  const [row] = await transaction
    .insert(summaries)
    .values({
      billVersionId: versionId,
      generator: LSA_GENERATOR,
      headline: digest.headline,
      bodyMarkdown: digest.bodyMarkdown,
      structured: digest.structured,
      inputSha256: digest.inputSha256,
      reviewStatus: LSA_REVIEW_STATUS,
      model: null,
      promptVersion: null,
      inputTokens: null,
      outputTokens: null,
      supersedesId,
      isCurrent: false,
    })
    .returning({ id: summaries.id });
  if (row === undefined) {
    throw new Error(
      `reconcileIndianaDigest: summary insert on version ${versionId} returned no row`,
    );
  }
  return row.id;
}

/**
 * 1. `not-provided` → nothing touched. 2. Read the bill's lsa rows. 3. `absent` → the current
 * row(s) become non-current (`retired`), else `absent`. 4. A digest with no live version →
 * `deferred`. 5. A non-lsa row current on the latest version keeps its slot: the lsa row is stored
 * non-current if new, and current lsa rows on older versions become non-current (`ceded`). 6. A row with (latest version, hash) exists → `unchanged` when it
 * is the only current lsa row, else it becomes the only current one (`restored`). 7. Otherwise
 * insert non-current with `supersedes_id` → the previous current row, clear the current rows, set
 * the new one current (the order `summaries_current_bv_idx` requires) → `inserted`/`superseded`.
 */
export async function reconcileIndianaDigest(
  transaction: DatabaseExecutor,
  input: ReconcileIndianaDigestInput,
): Promise<IndianaDigestOutcome> {
  const { digest } = input;
  if (digest.kind === 'not-provided') {
    return 'not-provided';
  }
  const stored = await readBillDigestRows(transaction, input.billId);
  const currentIds = stored.filter((row) => row.isCurrent).map((row) => row.id);
  if (digest.kind === 'absent') {
    if (currentIds.length === 0) {
      return 'absent';
    }
    await clearCurrent(transaction, currentIds);
    return 'retired';
  }
  if (input.latestVersionKey === null) {
    return 'deferred';
  }
  const targetVersionId = input.versionIdsByKey.get(input.latestVersionKey);
  if (targetVersionId === undefined) {
    throw new Error(
      `reconcileIndianaDigest: latest version ${input.latestVersionKey} of bill ${input.billId} is not in the version set just written`,
    );
  }
  const existing = stored.find(
    (row) => row.versionId === targetVersionId && row.inputSha256 === digest.inputSha256,
  );
  if (await isSlotHeldByOtherGenerator(transaction, targetVersionId)) {
    if (existing === undefined) {
      await insertDigestRow(transaction, targetVersionId, digest, null);
    }
    // Invariant (design §1.2): a current lsa row may only sit on the latest live version, and that
    // slot is held by another generator, so no lsa row of this bill stays current.
    await clearCurrent(transaction, currentIds);
    return 'ceded';
  }
  if (existing !== undefined) {
    if (currentIds.length === 1 && currentIds[0] === existing.id) {
      return 'unchanged';
    }
    await clearCurrent(
      transaction,
      currentIds.filter((id) => id !== existing.id),
    );
    if (!existing.isCurrent) {
      await makeCurrent(transaction, existing.id);
    }
    return 'restored';
  }
  const [onlyCurrentId] = currentIds;
  const supersedesId =
    currentIds.length === 1 && onlyCurrentId !== undefined ? onlyCurrentId : null;
  const insertedId = await insertDigestRow(transaction, targetVersionId, digest, supersedesId);
  await clearCurrent(transaction, currentIds);
  await makeCurrent(transaction, insertedId);
  return currentIds.length === 0 ? 'inserted' : 'superseded';
}
