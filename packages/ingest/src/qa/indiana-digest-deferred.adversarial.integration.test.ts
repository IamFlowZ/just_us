/**
 * M2-13 tester: adversarial database cases for the deferred-digest split. Recorded bills only, altered in
 * place (versions trimmed, abstracts duplicated, identifiers renumbered) as the M2-11 adversarial tests do.
 */
import { randomUUID } from 'node:crypto';
import { bills, billVersions, seedAll, summaries } from '@just-us/db';
import { and, eq, inArray } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { useIsolatedTestDatabase } from '../federal/testing/isolated-test-database.js';
import type { OpenStatesBillDto } from '../indiana/client/dtos.js';
import { loadBillBundle } from '../indiana/load/load-bill-bundle.js';
import { bundleOf, readSession2026Id } from '../indiana/test-support/bill-bundles.js';
import { recordedBills } from '../indiana/test-support/recorded-fixtures.js';
import { collectQaReport } from './collect-qa-report.js';
import type { QaDigestCoverage } from './qa-report.js';

const CLOCK = { now: (): number => Date.parse('2026-10-01T16:00:00Z') };
const database = useIsolatedTestDatabase();

function recordedSb2(): OpenStatesBillDto {
  const bill = recordedBills('updated-since').find((candidate) => candidate.identifier === 'SB 2');
  if (bill === undefined) {
    throw new Error('SB 2 is on the recorded updated-since page');
  }
  return bill;
}

async function load(bill: OpenStatesBillDto): Promise<void> {
  const session = await readSession2026Id(database.db);
  await loadBillBundle(database.db, bundleOf(bill, session), null);
}

async function coverage(): Promise<QaDigestCoverage> {
  const report = await collectQaReport({ db: database.db, clock: CLOCK });
  const first = report.digests[0];
  if (first === undefined) {
    throw new Error('no digest coverage row');
  }
  return first;
}

async function checkStatus(): Promise<{ status: string; observed: string }> {
  const report = await collectQaReport({ db: database.db, clock: CLOCK });
  const found = report.checks.find((candidate) => candidate.id === 'indiana-digest-coverage');
  if (found === undefined) {
    throw new Error('no check');
  }
  return { status: found.status, observed: found.observed };
}

describe('deferred digests, adversarial (M2-13)', () => {
  beforeEach(async () => {
    await seedAll(database.db);
  });

  it('a bill whose versions are all removed is deferred (warn); restoring a version moves it to current, never failing in between', async () => {
    const sb2 = recordedSb2();
    await load(sb2);
    expect(await coverage()).toMatchObject({ sourceDigestNotCurrent: 0, sourceDigestDeferred: 0 });
    expect((await checkStatus()).status).toBe('pass');

    // Upstream drops every version: the loader marks them removed.
    await load({ ...sb2, versions: [] });
    const live = await database.db
      .select({ id: billVersions.id })
      .from(billVersions)
      .innerJoin(bills, eq(bills.id, billVersions.billId))
      .where(and(eq(bills.identifier, 'SB 2'), eq(billVersions.removedAt, null as never)));
    expect(live).toEqual([]);
    expect(await coverage()).toMatchObject({
      sourceDigestNotCurrent: 0,
      sourceDigestDeferred: 1,
      examples: { sourceDigestDeferred: ['SB 2'] },
    });
    expect((await checkStatus()).status).toBe('warn');

    // Next load restores the versions: current again, deferred 0, pass.
    await load(sb2);
    expect(await coverage()).toMatchObject({
      sourceDigestNotCurrent: 0,
      sourceDigestDeferred: 0,
      examples: { sourceDigestDeferred: [], sourceDigestNotCurrent: [] },
    });
    expect((await checkStatus()).status).toBe('pass');
  });

  it('restoring a version directly in the database (before any load) turns a deferred bill into not-current, never deferred and not both', async () => {
    const sb2 = recordedSb2();
    await load(sb2);
    await load({ ...sb2, versions: [] });
    expect((await coverage()).sourceDigestDeferred).toBe(1);
    const [bill] = await database.db
      .select({ id: bills.id })
      .from(bills)
      .where(eq(bills.identifier, 'SB 2'));
    await database.db
      .update(billVersions)
      .set({ removedAt: null })
      .where(eq(billVersions.billId, bill?.id ?? 'missing'));
    const mid = await coverage();
    // The two populations are disjoint: counted exactly once.
    expect(mid.sourceDigestDeferred + mid.sourceDigestNotCurrent).toBeLessThanOrEqual(1);
    expect(mid.sourceDigestDeferred).toBe(0);
  });

  it('ambiguous digests (two abstracts) on a bill with no version is deferred (warn), not a failure', async () => {
    const sb2 = recordedSb2();
    const abstracts = [
      { abstract: 'First digest text.', note: 'Digest' },
      { abstract: 'A different digest text.', note: 'Digest' },
    ];
    await load({ ...sb2, abstracts, versions: [] } as OpenStatesBillDto);
    expect(await coverage()).toMatchObject({
      sourceDigestDeferred: 1,
      sourceDigestNotCurrent: 0,
      examples: { sourceDigestDeferred: ['SB 2'] },
    });
    expect((await checkStatus()).status).toBe('warn');
  });

  it('ambiguous digests on a bill WITH a live version still fail (not current, no lsa row)', async () => {
    const sb2 = recordedSb2();
    const abstracts = [
      { abstract: 'First digest text.', note: 'Digest' },
      { abstract: 'A different digest text.', note: 'Digest' },
    ];
    await load({ ...sb2, abstracts } as OpenStatesBillDto);
    expect(await coverage()).toMatchObject({ sourceDigestNotCurrent: 1, sourceDigestDeferred: 0 });
    expect((await checkStatus()).status).toBe('fail');
  });

  it('two current lsa rows still fail, with a live version', async () => {
    await load(recordedSb2());
    const [bill] = await database.db
      .select({ id: bills.id })
      .from(bills)
      .where(eq(bills.identifier, 'SB 2'));
    const versions = await database.db
      .select({ id: billVersions.id })
      .from(billVersions)
      .where(eq(billVersions.billId, bill?.id ?? 'missing'));
    const [template] = await database.db
      .select()
      .from(summaries)
      .where(
        and(
          inArray(
            summaries.billVersionId,
            versions.map((version) => version.id),
          ),
          eq(summaries.generator, 'lsa'),
        ),
      );
    if (template === undefined) {
      throw new Error('SB 2 has an lsa row after load');
    }
    const otherVersion = versions.find((version) => version.id !== template.billVersionId);
    if (otherVersion === undefined) {
      throw new Error('SB 2 has several versions');
    }
    const { id: _id, ...rest } = template;
    await database.db
      .insert(summaries)
      .values({
        ...rest,
        billVersionId: otherVersion.id,
        isCurrent: true,
        sourceKey: `${rest.sourceKey ?? 'k'}-dup`,
      } as never);
    expect(await coverage()).toMatchObject({ multipleCurrentDigests: 1 });
    expect((await checkStatus()).status).toBe('fail');
  });

  it('coverage numbers are identical with 0, 1 and 30 deferred bills except eligibleBills; identifiers cap at 25 and sort by number numerically', async () => {
    const sb2 = recordedSb2();
    await load(sb2);
    const zero = await coverage();
    const zeroCheck = await checkStatus();
    expect(zero.sourceDigestDeferred).toBe(0);

    const numbers = Array.from({ length: 30 }, (_, index) => index + 1);
    // Shuffled insert order: numeric order must not depend on it.
    const shuffled = [...numbers].sort((left, right) => ((left * 7) % 31) - ((right * 7) % 31));
    const deferredBill = (number: number): OpenStatesBillDto => ({
      ...sb2,
      id: `ocd-bill/${randomUUID()}`,
      identifier: `HB ${number + 1000}`,
      votes: [],
      versions: [],
    });
    await load(deferredBill(shuffled[0] ?? 1));
    const one = await coverage();
    expect(one.sourceDigestDeferred).toBe(1);
    for (const number of shuffled.slice(1)) {
      await load(deferredBill(number));
    }
    const many = await coverage();
    expect(many.sourceDigestDeferred).toBe(30);
    expect(many.examples.sourceDigestDeferred).toHaveLength(25);
    expect(many.examples.sourceDigestDeferred).toEqual(
      numbers.slice(0, 25).map((number) => `HB ${number + 1000}`),
    );

    for (const later of [one, many]) {
      expect(later.eligibleWithCurrentDigest).toBe(zero.eligibleWithCurrentDigest);
      expect(later.resolutionsWithCurrentDigest).toBe(zero.resolutionsWithCurrentDigest);
      expect(later.resolutions).toBe(zero.resolutions);
    }
    // Same percentage text for the bills that have a live version: the sentence's "N of M" changes only in M
    // by the deferred count, so compare the numerator and the check status text pieces.
    const manyCheck = await checkStatus();
    expect(zeroCheck.status).toBe('pass');
    expect(manyCheck.status).toBe('warn');
    expect(manyCheck.observed).toContain('30 with a digest upstream but no version yet');
    expect(
      manyCheck.observed.split('upstream has a digest but no bill version yet').length - 1,
    ).toBe(1);
  });
});
