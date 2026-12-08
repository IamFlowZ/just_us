/**
 * M2-11 tester: adversarial cases for the LSA digest writer, derived from the design's invariant
 * (at most one current lsa row per bill, on its latest live version; rows never deleted; the
 * same text returning restores a row in place) and the unique index `summaries_official_idx`.
 */
import { bills, billVersions, seedAll, summaries } from '@just-us/db';
import { useTestDatabase, withDeletesForbidden } from '@just-us/db/testing';
import { and, asc, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import type { OpenStatesBillDto } from '../client/dtos.js';
import type { BillBundle } from '../map/map-bill.js';
import { bundleOf, readSession2026Id } from '../test-support/bill-bundles.js';
import { recordedBills, recordedDigestEdgeBill } from '../test-support/recorded-fixtures.js';
import { loadBillBundle } from './load-bill-bundle.js';
import { readExistingBillState } from './read-existing-bill-state.js';

const GUARDED_TABLES = ['summaries', 'bill_actions', 'bill_versions', 'sponsorships', 'votes'];
const SB_2_LATEST_KEY = 'SB0002.06.ENRH';
const SB_2_PREVIOUS_KEY = 'SB0002.04.ENGS';

function sb2(): OpenStatesBillDto {
  const bill = recordedBills('updated-since').find((candidate) => candidate.identifier === 'SB 2');
  if (bill === undefined) {
    throw new Error('the updated-since page lost SB 2');
  }
  return bill;
}

function sb2BeforeEnrolment(): OpenStatesBillDto {
  const bill = sb2();
  return {
    ...bill,
    versions: bill.versions.filter(
      (version) => !version.links.some((link) => link.url.endsWith(`${SB_2_LATEST_KEY}.pdf`)),
    ),
  };
}

describe('reconcileIndianaDigest adversarial', () => {
  const database = useTestDatabase();
  let sessionId = '';

  beforeEach(async () => {
    await seedAll(database.db);
    sessionId = await readSession2026Id(database.db);
  });

  function guarded(scenario: () => Promise<void>): Promise<void> {
    return withDeletesForbidden(database.pool, GUARDED_TABLES, scenario);
  }

  async function load(bill: OpenStatesBillDto, override?: Partial<BillBundle>) {
    const existing = await readExistingBillState(database.db, bill.id);
    const bundle = {
      ...bundleOf(bill, sessionId, existing === null ? {} : { previous: existing.previous }),
      ...override,
    };
    return loadBillBundle(database.db, bundle, existing);
  }

  async function rows(billSourceId: string) {
    return database.db
      .select({
        id: summaries.id,
        versionKey: billVersions.sourceKey,
        generator: summaries.generator,
        inputSha256: summaries.inputSha256,
        isCurrent: summaries.isCurrent,
        supersedesId: summaries.supersedesId,
      })
      .from(summaries)
      .innerJoin(billVersions, eq(billVersions.id, summaries.billVersionId))
      .innerJoin(bills, eq(bills.id, billVersions.billId))
      .where(eq(bills.sourceId, billSourceId))
      .orderBy(asc(summaries.createdAt), asc(summaries.id));
  }

  async function versionId(billSourceId: string, key: string): Promise<string> {
    const [row] = await database.db
      .select({ id: billVersions.id })
      .from(billVersions)
      .innerJoin(bills, eq(bills.id, billVersions.billId))
      .where(and(eq(bills.sourceId, billSourceId), eq(billVersions.sourceKey, key)));
    if (row === undefined) {
      throw new Error(`no version ${key}`);
    }
    return row.id;
  }

  const currentKeys = (all: Awaited<ReturnType<typeof rows>>): readonly string[] =>
    all.filter((row) => row.isCurrent).map((row) => row.versionKey);

  /** SB 2 loaded before and after enrolment: row A (previous print, non-current), row B (latest, current). */
  async function twoRowsSameText() {
    await load(sb2BeforeEnrolment());
    await load(sb2());
    const [a, b] = await rows(sb2().id);
    if (a === undefined || b === undefined) {
      throw new Error('expected two rows');
    }
    return { a, b };
  }

  it('restored: several current lsa rows at once collapse to the single row on the latest version', () =>
    guarded(async () => {
      const { a, b } = await twoRowsSameText();
      await database.db.update(summaries).set({ isCurrent: true }).where(eq(summaries.id, a.id));
      expect(currentKeys(await rows(sb2().id))).toHaveLength(2);
      expect((await load(sb2())).digest).toBe('restored');
      const after = await rows(sb2().id);
      expect(after.filter((row) => row.isCurrent).map((row) => row.id)).toEqual([b.id]);
      expect(after).toHaveLength(2);
    }));

  it('restored: target row non-current while an older-version row is current makes the target current and clears the other', () =>
    guarded(async () => {
      const { a, b } = await twoRowsSameText();
      await database.db.update(summaries).set({ isCurrent: false }).where(eq(summaries.id, b.id));
      await database.db.update(summaries).set({ isCurrent: true }).where(eq(summaries.id, a.id));
      expect((await load(sb2())).digest).toBe('restored');
      const after = await rows(sb2().id);
      expect(after.filter((row) => row.isCurrent).map((row) => row.id)).toEqual([b.id]);
    }));

  it('a changed digest with several current rows supersedes without violating an index and leaves one current row', () =>
    guarded(async () => {
      const { a } = await twoRowsSameText();
      await database.db.update(summaries).set({ isCurrent: true }).where(eq(summaries.id, a.id));
      const other = { ...sb2(), abstracts: recordedDigestEdgeBill('HB 1273').abstracts };
      expect((await load(other)).digest).toBe('superseded');
      const after = await rows(sb2().id);
      expect(after).toHaveLength(3);
      expect(currentKeys(after)).toEqual([SB_2_LATEST_KEY]);
    }));

  it.fails('KNOWN DEFECT (ceded): a current lsa row left on an older version is not retired when the latest slot is ceded', () =>
    guarded(async () => {
      await load(sb2BeforeEnrolment());
      expect(currentKeys(await rows(sb2().id))).toEqual([SB_2_PREVIOUS_KEY]);
      await load(sb2(), { digest: { kind: 'not-provided' } });
      const latest = await versionId(sb2().id, SB_2_LATEST_KEY);
      await database.db.insert(summaries).values({
        billVersionId: latest,
        generator: 'human',
        headline: 'Edited',
        bodyMarkdown: 'Edited.',
        structured: {},
        inputSha256: 'human-edit',
        isCurrent: true,
      });
      expect((await load(sb2())).digest).toBe('ceded');
      // Design 1.2: a current lsa row, if any, is on the latest version. Today the stale one stays current.
      const lsaCurrent = (await rows(sb2().id)).filter(
        (row) => row.generator === 'lsa' && row.isCurrent,
      );
      expect(lsaCurrent.filter((row) => row.versionKey !== SB_2_LATEST_KEY)).toEqual([]);
    }));

  it('idempotency: digest, None, vanished, reappears, repeated: one row, same id, never deleted', () =>
    guarded(async () => {
      await load(sb2());
      const [first] = await rows(sb2().id);
      const none = { ...sb2(), abstracts: recordedDigestEdgeBill('SB 40').abstracts };
      const gone = { ...sb2(), abstracts: [] };
      const outcomes = [];
      for (const bill of [none, none, gone, gone, none, sb2(), sb2(), sb2()]) {
        outcomes.push((await load(bill)).digest);
      }
      expect(outcomes).toEqual([
        'retired',
        'absent',
        'absent',
        'absent',
        'absent',
        'restored',
        'unchanged',
        'unchanged',
      ]);
      expect(await rows(sb2().id)).toEqual([first]);
    }));

  it('A then B then A then C on one version: A restored in place, C supersedes the single current row', () =>
    guarded(async () => {
      const b = { ...sb2(), abstracts: recordedDigestEdgeBill('HB 1273').abstracts };
      const c = { ...sb2(), abstracts: recordedDigestEdgeBill('HB 1001').abstracts };
      await load(sb2());
      await load(b);
      expect((await load(sb2())).digest).toBe('restored');
      expect((await load(c)).digest).toBe('superseded');
      const all = await rows(sb2().id);
      expect(all).toHaveLength(3);
      expect(all.filter((row) => row.isCurrent)).toHaveLength(1);
      expect(all[2]?.supersedesId).toBe(all[0]?.id);
    }));

  it('summaries_official_idx: same (version, generator, hash) without a model is rejected; with a model, or on another version, it is allowed', async () => {
    await load(sb2());
    const [row] = await rows(sb2().id);
    const latest = await versionId(sb2().id, SB_2_LATEST_KEY);
    const previous = await versionId(sb2().id, SB_2_PREVIOUS_KEY);
    const base = {
      generator: 'lsa' as const,
      headline: 'h',
      bodyMarkdown: 'b',
      structured: {},
      inputSha256: row?.inputSha256 ?? '',
    };
    await expect(
      database.db.insert(summaries).values({ ...base, billVersionId: latest, isCurrent: false }),
    ).rejects.toThrow();
    await database.db
      .insert(summaries)
      .values({ ...base, billVersionId: previous, isCurrent: false });
    await database.db
      .insert(summaries)
      .values({ ...base, billVersionId: latest, isCurrent: false, model: 'm', promptVersion: 'p' });
  });

  it('a bill with a digest whose versions are all dropped is deferred and the old row is left as stored', () =>
    guarded(async () => {
      await load(sb2());
      const before = await rows(sb2().id);
      expect((await load({ ...sb2(), versions: [] })).digest).toBe('deferred');
      expect(await rows(sb2().id)).toEqual(before);
    }));
});
