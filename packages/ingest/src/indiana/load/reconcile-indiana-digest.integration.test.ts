/**
 * M2-11 §4.2: the LSA digest writer, driven through `loadBillBundle` with recorded bills (changes
 * over time are built by recombining recorded parts: a version dropped, another bill's abstract).
 * Every scenario runs with DELETE forbidden on summaries and the bill's child tables.
 */
import { bills, billVersions, schema, seedAll, summaries } from '@just-us/db';
import { useTestDatabase, withDeletesForbidden } from '@just-us/db/testing';
import { and, asc, eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { beforeEach, describe, expect, it } from 'vitest';
import type { OpenStatesBillDto } from '../client/dtos.js';
import type { BillBundle } from '../map/map-bill.js';
import { bundleOf, readSession2026Id } from '../test-support/bill-bundles.js';
import { recordedBills, recordedDigestEdgeBill } from '../test-support/recorded-fixtures.js';
import { loadBillBundle } from './load-bill-bundle.js';
import { readExistingBillState } from './read-existing-bill-state.js';

const GUARDED_TABLES = [
  'summaries',
  'bill_actions',
  'bill_versions',
  'sponsorships',
  'vote_positions',
  'votes',
];
const SB_2_LATEST_KEY = 'SB0002.06.ENRH';
const SB_2_PREVIOUS_KEY = 'SB0002.04.ENGS';

function sb2(): OpenStatesBillDto {
  const bill = recordedBills('updated-since').find((candidate) => candidate.identifier === 'SB 2');
  if (bill === undefined) {
    throw new Error('the updated-since page lost SB 2');
  }
  return bill;
}

/** SB 2 without its enrolled print (as before the enrolment). */
function sb2BeforeEnrolment(): OpenStatesBillDto {
  const bill = sb2();
  return {
    ...bill,
    versions: bill.versions.filter(
      (version) => !version.links.some((link) => link.url.endsWith(`${SB_2_LATEST_KEY}.pdf`)),
    ),
  };
}

/** SB 2 carrying SB 40's recorded "None" abstract. */
function sb2WithNoneDigest(): OpenStatesBillDto {
  return { ...sb2(), abstracts: recordedDigestEdgeBill('SB 40').abstracts };
}

/** SB 2 carrying HB 1273's recorded digest (a different text). */
function sb2WithOtherDigest(): OpenStatesBillDto {
  return { ...sb2(), abstracts: recordedDigestEdgeBill('HB 1273').abstracts };
}

describe('reconcileIndianaDigest through loadBillBundle', () => {
  const database = useTestDatabase();
  let sessionId = '';

  beforeEach(async () => {
    await seedAll(database.db);
    sessionId = await readSession2026Id(database.db);
  });

  function guarded(scenario: () => Promise<void>): Promise<void> {
    return withDeletesForbidden(database.pool, GUARDED_TABLES, scenario);
  }

  async function mapped(bill: OpenStatesBillDto): Promise<BillBundle> {
    const existing = await readExistingBillState(database.db, bill.id);
    return bundleOf(bill, sessionId, existing === null ? {} : { previous: existing.previous });
  }

  async function load(bill: OpenStatesBillDto, override?: Partial<BillBundle>) {
    const existing = await readExistingBillState(database.db, bill.id);
    const bundle = { ...(await mapped(bill)), ...override };
    return loadBillBundle(database.db, bundle, existing);
  }

  /** Every summary of the bill, oldest first, with its version's key. */
  async function digestRows(billSourceId: string) {
    return database.db
      .select({
        id: summaries.id,
        versionKey: billVersions.sourceKey,
        generator: summaries.generator,
        headline: summaries.headline,
        bodyMarkdown: summaries.bodyMarkdown,
        inputSha256: summaries.inputSha256,
        isCurrent: summaries.isCurrent,
        supersedesId: summaries.supersedesId,
        reviewStatus: summaries.reviewStatus,
        model: summaries.model,
        promptVersion: summaries.promptVersion,
        structured: summaries.structured,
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

  it('first load inserts one current auto-approved lsa row on the latest version; a re-run writes no summary', () =>
    guarded(async () => {
      const bill = sb2();
      expect((await load(bill)).digest).toBe('inserted');
      const [row, ...others] = await digestRows(bill.id);
      expect(others).toEqual([]);
      expect(row).toMatchObject({
        versionKey: SB_2_LATEST_KEY,
        generator: 'lsa',
        headline: 'Bail procedures.',
        bodyMarkdown: bill.abstracts[0]?.abstract,
        isCurrent: true,
        supersedesId: null,
        reviewStatus: 'auto_approved',
        model: null,
        promptVersion: null,
        structured: { source: 'openstates', note: 'Digest' },
      });

      const recording: string[] = [];
      const recordingDb = drizzle(database.pool, {
        schema,
        logger: { logQuery: (query: string) => void recording.push(query) },
      });
      const existing = await readExistingBillState(database.db, bill.id);
      const outcome = await loadBillBundle(recordingDb, await mapped(bill), existing);
      expect(outcome.digest).toBe('unchanged');
      expect(recording.filter((query) => /^(insert into|update) "summaries"/i.test(query))).toEqual(
        [],
      );
      expect(await digestRows(bill.id)).toEqual([row]);
    }));

  it('a changed digest supersedes: new row on the same version pointing at the old, old non-current', () =>
    guarded(async () => {
      await load(sb2());
      const [first] = await digestRows(sb2().id);
      expect((await load(sb2WithOtherDigest())).digest).toBe('superseded');
      const rows = await digestRows(sb2().id);
      expect(rows).toHaveLength(2);
      expect(rows[0]).toMatchObject({ id: first?.id, isCurrent: false });
      expect(rows[1]).toMatchObject({
        versionKey: SB_2_LATEST_KEY,
        isCurrent: true,
        supersedesId: first?.id,
      });
      // The original text returning makes the first row current again, in place.
      expect((await load(sb2())).digest).toBe('restored');
      expect((await digestRows(sb2().id)).map((row) => [row.id, row.isCurrent])).toEqual([
        [first?.id, true],
        [rows[1]?.id, false],
      ]);
    }));

  it('a new latest version supersedes onto it; dropping it again restores the earlier row in place', () =>
    guarded(async () => {
      expect((await load(sb2BeforeEnrolment())).digest).toBe('inserted');
      const [beforeEnrolment] = await digestRows(sb2().id);
      expect(beforeEnrolment).toMatchObject({ versionKey: SB_2_PREVIOUS_KEY, isCurrent: true });

      expect((await load(sb2())).digest).toBe('superseded');
      const afterEnrolment = await digestRows(sb2().id);
      expect(afterEnrolment.map((row) => [row.versionKey, row.isCurrent])).toEqual([
        [SB_2_PREVIOUS_KEY, false],
        [SB_2_LATEST_KEY, true],
      ]);
      expect(afterEnrolment[1]?.supersedesId).toBe(beforeEnrolment?.id);
      expect(afterEnrolment[1]?.inputSha256).toBe(beforeEnrolment?.inputSha256);

      // The enrolled print vanishes upstream: its version is marked removed, the earlier row returns.
      expect((await load(sb2BeforeEnrolment())).digest).toBe('restored');
      expect((await digestRows(sb2().id)).map((row) => [row.id, row.isCurrent])).toEqual([
        [beforeEnrolment?.id, true],
        [afterEnrolment[1]?.id, false],
      ]);
    }));

  it('"None" retires the current row; the digest coming back restores it in place', () =>
    guarded(async () => {
      await load(sb2());
      const [first] = await digestRows(sb2().id);
      expect((await load(sb2WithNoneDigest())).digest).toBe('retired');
      expect(await digestRows(sb2().id)).toEqual([{ ...first, isCurrent: false }]);
      expect((await load(sb2WithNoneDigest())).digest).toBe('absent');
      expect((await load(sb2())).digest).toBe('restored');
      expect(await digestRows(sb2().id)).toEqual([first]);
    }));

  it('a bill without a digest writes nothing (SB 40 "None", HR 15 no abstract)', () =>
    guarded(async () => {
      const sb40 = recordedDigestEdgeBill('SB 40');
      const hr15 = recordedDigestEdgeBill('HR 15');
      expect((await load(sb40)).digest).toBe('absent');
      expect((await load(hr15)).digest).toBe('absent');
      expect(await digestRows(sb40.id)).toEqual([]);
      expect(await digestRows(hr15.id)).toEqual([]);
    }));

  it('a digest on a bill without versions is deferred; not-provided touches nothing', () =>
    guarded(async () => {
      expect((await load({ ...sb2(), versions: [] })).digest).toBe('deferred');
      expect(await digestRows(sb2().id)).toEqual([]);

      await load(sb2());
      const stored = await digestRows(sb2().id);
      expect((await load(sb2WithOtherDigest(), { digest: { kind: 'not-provided' } })).digest).toBe(
        'not-provided',
      );
      expect((await load(sb2WithNoneDigest(), { digest: { kind: 'not-provided' } })).digest).toBe(
        'not-provided',
      );
      expect(await digestRows(sb2().id)).toEqual(stored);
    }));

  it('cedes the slot to a current non-lsa summary on the latest version, without a unique violation', () =>
    guarded(async () => {
      await load({ ...sb2(), abstracts: [] });
      const latest = await versionId(sb2().id, SB_2_LATEST_KEY);
      const [llmRow] = await database.db
        .insert(summaries)
        .values({
          billVersionId: latest,
          generator: 'llm',
          headline: 'A generated summary',
          bodyMarkdown: 'Generated.',
          structured: {},
          model: 'test-model',
          promptVersion: 'v0',
          inputSha256: 'test-hash',
          isCurrent: true,
        })
        .returning({ id: summaries.id });

      expect((await load(sb2())).digest).toBe('ceded');
      expect((await load(sb2())).digest).toBe('ceded');
      const rows = await digestRows(sb2().id);
      expect(rows.map((row) => [row.generator, row.isCurrent])).toEqual([
        ['llm', true],
        ['lsa', false],
      ]);
      expect(rows[0]?.id).toBe(llmRow?.id);
    }));
});
