/** M2-18 U3, tester round: 11/12 and 23/24 runs on the real SQL path, an unrelated scope, and a bill that is hydrated later. */
import { bills, ingestRuns, legislativeSessions, seedAll } from '@just-us/db';
import { and, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { useIsolatedTestDatabase } from '../../federal/testing/isolated-test-database.js';
import { evaluateQaChecks } from '../evaluate-qa-checks.js';
import { QA_THRESHOLDS } from '../qa-thresholds.js';
import { healthySections } from '../testing/qa-report-builders.js';
import { readFederalDetailPending } from './federal-detail-pending.js';

const database = useIsolatedTestDatabase();
const CREATED_AT = new Date('2026-10-01T00:00:00Z');
const HOUR = 3_600_000;

async function bill(number: number): Promise<void> {
  const [session] = await database.db
    .select({ id: legislativeSessions.id })
    .from(legislativeSessions)
    .where(
      and(eq(legislativeSessions.level, 'federal'), eq(legislativeSessions.identifier, '119')),
    );
  if (session === undefined) throw new Error('no 119');
  await database.db.insert(bills).values({
    level: 'federal',
    source: 'congress_gov',
    sourceId: `119-hr-${number}`,
    sessionId: session.id,
    chamber: 'house',
    billType: 'hr',
    number,
    identifier: `H.R. ${number}`,
    slug: `hr-${number}-119`,
    title: 't',
    createdAt: CREATED_AT,
  });
}
async function runs(count: number, scope = 'federal:bills:119'): Promise<void> {
  for (let i = 1; i <= count; i += 1) {
    const startedAt = new Date(CREATED_AT.getTime() + i * HOUR);
    await database.db.insert(ingestRuns).values({
      source: 'congress_gov',
      scope,
      startedAt,
      finishedAt: new Date(startedAt.getTime() + 1000),
      status: 'succeeded',
    });
  }
}
async function status(): Promise<string> {
  const pending = await readFederalDetailPending(database.db);
  const checks = evaluateQaChecks(
    { ...healthySections(), federalDetailPending: pending },
    QA_THRESHOLDS,
  );
  return checks.find((c) => c.id === 'federal-detail-pending')?.status ?? 'missing';
}

beforeEach(async () => {
  await seedAll(database.db);
});

describe('federal-detail-pending thresholds on real rows', () => {
  it('threshold constants are 12 warn / 24 fail', () => {
    expect(QA_THRESHOLDS.federalDetailPendingRunsWarn).toBe(12);
  });
  it.each([
    [0, 'pass'],
    [11, 'pass'],
    [12, 'warn'],
    [23, 'warn'],
    [24, 'fail'],
    [30, 'fail'],
  ] as const)('%i runs → %s', async (count, expected) => {
    await bill(1);
    await runs(count);
    expect(await status()).toBe(expected);
  });
  it('runs of another scope with the same source (federal:votes:119, federal:members) never count', async () => {
    await bill(1);
    await runs(40, 'federal:votes:119');
    await runs(40, 'federal:members:119');
    expect(await status()).toBe('pass');
  });
  it('a bill hydrated after 30 runs clears the check', async () => {
    await bill(1);
    await runs(30);
    expect(await status()).toBe('fail');
    await database.db
      .update(bills)
      .set({ detailFetchedAt: new Date(CREATED_AT.getTime() + 31 * HOUR) });
    expect(await status()).toBe('pass');
    expect(await readFederalDetailPending(database.db)).toEqual([]);
  });
  it('a fresh bill created after the old runs starts from zero', async () => {
    await runs(30);
    await database.db.insert(bills).values({
      level: 'federal',
      source: 'congress_gov',
      sourceId: '119-hr-2',
      chamber: 'house',
      billType: 'hr',
      number: 2,
      identifier: 'H.R. 2',
      slug: 'hr-2-119',
      title: 't',
      sessionId:
        (
          await database.db
            .select({ id: legislativeSessions.id })
            .from(legislativeSessions)
            .where(
              and(
                eq(legislativeSessions.level, 'federal'),
                eq(legislativeSessions.identifier, '119'),
              ),
            )
        )[0]?.id ?? '',
      createdAt: new Date(CREATED_AT.getTime() + 100 * HOUR),
    });
    expect(await status()).toBe('pass');
  });
});
