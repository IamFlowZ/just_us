/**
 * M2-11 tester: the digest-coverage QA SQL reads `bills.raw.payload.abstracts` itself, so it must
 * agree with the mapper on what counts as a real digest. Raw payloads are altered in place on
 * recorded bills (no fixture is invented): shapes the two adapters can really store.
 */
import { bills, seedAll } from '@just-us/db';
import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { useIsolatedTestDatabase } from '../federal/testing/isolated-test-database.js';
import { loadBillBundle } from '../indiana/load/load-bill-bundle.js';
import { mapDigest } from '../indiana/map/map-digest.js';
import { bundleOf, readSession2026Id } from '../indiana/test-support/bill-bundles.js';
import {
  recordedBill,
  recordedBills,
  recordedDigestEdgeBill,
} from '../indiana/test-support/recorded-fixtures.js';
import { collectQaReport } from './collect-qa-report.js';

const CLOCK = { now: (): number => Date.parse('2026-10-01T16:00:00Z') };

describe('indiana-digest-coverage SQL versus mapDigest', () => {
  const database = useIsolatedTestDatabase();

  beforeEach(async () => {
    await seedAll(database.db);
    const session = await readSession2026Id(database.db);
    for (const bill of [
      recordedBills('updated-since').find((candidate) => candidate.identifier === 'SB 2'),
      recordedDigestEdgeBill('SB 40'),
    ]) {
      if (bill === undefined) {
        throw new Error('fixture bill missing');
      }
      await loadBillBundle(database.db, bundleOf(bill, session), null);
    }
  });

  /** Rewrites SB 40's stored payload abstracts (it has no lsa row) and reads the report. */
  async function sourceDigestNotCurrentWhen(abstracts: unknown): Promise<number> {
    const [row] = await database.db
      .select({ raw: bills.raw, id: bills.id })
      .from(bills)
      .where(eq(bills.identifier, 'SB 40'));
    const raw = row?.raw as { payload: Record<string, unknown> };
    await database.db
      .update(bills)
      .set({ raw: { ...raw, payload: { ...raw.payload, abstracts } } })
      .where(eq(bills.identifier, 'SB 40'));
    const report = await collectQaReport({ db: database.db, clock: CLOCK });
    return report.digests[0]?.sourceDigestNotCurrent ?? -1;
  }

  const cases: ReadonlyArray<readonly [string, unknown]> = [
    ['"None" padded with newline', [{ abstract: '\nNone\n', note: 'Digest' }]],
    ['blank with tabs', [{ abstract: '\t \n', note: 'Digest' }]],
    ['lower-case note on None', [{ abstract: 'None', note: 'digest' }]],
    ['abstracts is null', null],
    ['abstracts is an object', {}],
    ['abstracts is a string', 'None'],
    ['element without abstract key', [{ note: 'Digest' }]],
    ['element with null abstract', [{ abstract: null, note: 'Digest' }]],
    ['None-led real text is a digest', [{ abstract: 'None of the funds', note: 'Digest' }]],
    ['non-Digest note with text', [{ abstract: 'Real text here.', note: 'Summary' }]],
    ['wrapped real digest', [{ abstract: 'would\nhave', note: 'Digest' }]],
    [
      'two different digests',
      [
        { abstract: 'one', note: 'Digest' },
        { abstract: 'two', note: 'Digest' },
      ],
    ],
  ];

  async function agrees(abstracts: unknown): Promise<boolean> {
    const records = Array.isArray(abstracts)
      ? abstracts.map((element: { abstract?: unknown; note?: unknown }) => ({
          abstract: typeof element.abstract === 'string' ? element.abstract : '',
          note: typeof element.note === 'string' ? element.note : '',
        }))
      : [];
    const mapper = mapDigest(records, 'Vehicle Bill.').digest;
    // Mapper "has a digest" is kind digest; ambiguous maps to not-provided but the SQL still
    // sees a source digest (design 5: QA flags it).
    const mapperSeesDigest = mapper.kind === 'digest' || mapper.kind === 'not-provided';
    const notCurrent = await sourceDigestNotCurrentWhen(abstracts);
    return (notCurrent === 1) === mapperSeesDigest;
  }

  it.each(cases)('SQL and mapper agree: %s', async (_name, abstracts) => {
    expect(await agrees(abstracts)).toBe(true);
  });

  // Fixed: the SQL collapses the mapper's whitespace set (DIGEST_WHITESPACE_CLASS), U+00A0 included.
  it('SQL and mapper agree: "None" with a non-breaking space', async () => {
    expect(await agrees([{ abstract: 'None\u00a0', note: 'Digest' }])).toBe(true);
  });

  // M2-13 AC2: a deferred bill (digest upstream, no live version) joins the denominator only; every
  // count for the bills that do have a live version stays as it was, and it is not "not current".
  it('a deferred bill leaves the coverage of bills with a live version unchanged', async () => {
    const before = (await collectQaReport({ db: database.db, clock: CLOCK })).digests[0];
    const session = await readSession2026Id(database.db);
    const hb1065 = recordedBill('HB 1065');
    expect(hb1065.versions.length).toBeGreaterThan(0);
    await loadBillBundle(database.db, bundleOf({ ...hb1065, versions: [] }, session), null);
    const after = (await collectQaReport({ db: database.db, clock: CLOCK })).digests[0];
    expect(before).toMatchObject({ sourceDigestNotCurrent: 0, sourceDigestDeferred: 0 });
    expect(after).toEqual({
      ...before,
      eligibleBills: (before?.eligibleBills ?? 0) + 1,
      sourceDigestDeferred: 1,
      examples: { ...before?.examples, sourceDigestDeferred: ['HB 1065'] },
    });
  });
});
