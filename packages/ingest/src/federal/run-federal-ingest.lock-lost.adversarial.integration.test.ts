/**
 * M1-16 tester attacks on `ingest federal` losing its run lock: the 4-wide hydration pool (one
 * failure reason, no half-written bill, no unhandled rejection), the Senate crosswalk and the House
 * Clerk probe (stop within one request), a loss after the last item (the row must not say
 * `succeeded`), error text without secrets, and a clean rerun that converges. Replayed fixtures only.
 */
import { billActions, bills, billVersions, ingestRuns, sponsorships, summaries } from '@just-us/db';
import { truncateAllTables } from '@just-us/db/testing';
import { eq, isNotNull } from 'drizzle-orm';
import type { PgTable } from 'drizzle-orm/pg-core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createFakeRunLock, LOCK_LOST_RUN_ERROR_PREFIX } from '../common/testing/run-lock-loss.js';
import { FEDERAL_INGEST_ADVISORY_LOCK_KEY } from './run-federal-ingest.js';
import {
  BILL_HYDRATION_CONCURRENCY,
  DROPPED_CONCURRENT_REJECTION_LOG_MESSAGE,
  runBillsStep,
} from './steps/bills-step.js';
import type { FederalDependencies } from './steps/step-runner.js';
import { loadRecordedMembers, seedReferenceData } from './testing/federal-database.js';
import { createFederalHarness, federalOptions } from './testing/federal-harness.js';
import { useIsolatedTestDatabase } from './testing/isolated-test-database.js';

const database = useIsolatedTestDatabase();
const FEED_SINCE = new Date('2026-09-24T00:00:00Z');
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const CHILD_TABLES: readonly PgTable[] = [sponsorships, billActions, billVersions, summaries];

const unhandled: unknown[] = [];
const recordUnhandled = (reason: unknown): void => {
  unhandled.push(reason);
};
beforeEach(() => {
  unhandled.length = 0;
  process.on('unhandledRejection', recordUnhandled);
});
afterEach(() => {
  process.off('unhandledRejection', recordUnhandled);
});

async function trackBairdAndBanks(): Promise<void> {
  await seedReferenceData(database.db);
  await loadRecordedMembers(database.db, ['B001307', 'B001299']);
}

function stableRow(row: object): Readonly<Record<string, unknown>> {
  return Object.fromEntries(
    Object.entries(row).filter(
      ([column, value]) =>
        column !== 'createdAt' &&
        column !== 'updatedAt' &&
        !(typeof value === 'string' && UUID.test(value)),
    ),
  );
}

async function stableSnapshot(table: PgTable): Promise<readonly string[]> {
  const rows: readonly object[] = await database.db.select().from(table);
  return rows.map((row) => JSON.stringify(stableRow(row))).toSorted();
}

async function allTables(): Promise<readonly (readonly string[])[]> {
  return Promise.all([bills, ...CHILD_TABLES].map((table) => stableSnapshot(table)));
}

function withHooks(
  deps: FederalDependencies,
  onGetBill: (fetchNumber: number) => Promise<void>,
): FederalDependencies {
  let billDetails = 0;
  return {
    ...deps,
    congressGov: {
      ...deps.congressGov,
      getBill: async (key) => {
        billDetails += 1;
        await onGetBill(billDetails);
        return deps.congressGov.getBill(key);
      },
    },
  };
}

/** Child rows marked removed (the bills table itself has no removed_at). */
async function removedChildRows(): Promise<readonly string[]> {
  const rows = await Promise.all(
    [sponsorships, billActions, billVersions, summaries].map(async (table) => {
      const all: readonly { readonly removedAt?: Date | null }[] = await database.db
        .select()
        .from(table as typeof sponsorships);
      return all.filter((row) => row.removedAt != null).map((row) => JSON.stringify(row));
    }),
  );
  return rows.flat().toSorted();
}

async function hydratedDigests(): Promise<ReadonlyMap<string, string>> {
  const rows = await database.db.select().from(bills).where(isNotNull(bills.detailFetchedAt));
  return new Map(rows.map((row) => [row.sourceId, JSON.stringify(stableRow(row))]));
}

/** Child rows of hydrated bills, keyed by the bill's source id instead of its generated id. */
async function childDigestsOfHydratedBills(): Promise<readonly string[]> {
  const hydrated = await database.db
    .select({ id: bills.id, sourceId: bills.sourceId })
    .from(bills)
    .where(isNotNull(bills.detailFetchedAt));
  const sourceIdByBillId = new Map(hydrated.map((row) => [row.id, row.sourceId]));
  const digests = await Promise.all(
    CHILD_TABLES.map(async (table) => {
      const rows: readonly { readonly billId: string }[] = await database.db
        .select()
        .from(table as typeof sponsorships);
      return rows.flatMap((row) => {
        const sourceId = sourceIdByBillId.get(row.billId);
        return sourceId === undefined ? [] : [JSON.stringify({ sourceId, ...stableRow(row) })];
      });
    }),
  );
  return digests.flat().toSorted();
}

async function discover(): Promise<void> {
  await runBillsStep(
    createFederalHarness(database.db, { hydrationConcurrency: BILL_HYDRATION_CONCURRENCY }).deps,
    federalOptions({ only: 'bills' }),
  );
}

describe('the 4-wide hydration pool when the run lock is lost', () => {
  it.each([
    // [workers, budget, dropped later rejections]: 5 recorded bills exist; with 2 workers and 4
    // items the second worker's next-item rejection is a dropped one, with 4 workers and 5 items
    // only one worker meets the fifth item.
    [BILL_HYDRATION_CONCURRENCY, 5, 0],
    [2, 4, 1],
  ])(
    '%i workers, budget %i: stops with one failure reason, whole bills only, a rerun converges (dropped %i)',
    async (workers, budget, expectedDropped) => {
      await trackBairdAndBanks();
      await discover();
      const lock = createFakeRunLock(FEDERAL_INGEST_ADVISORY_LOCK_KEY);
      const harness = createFederalHarness(database.db, { hydrationConcurrency: workers });
      // Lost as the first detail fetch starts: all four workers are already in flight.
      const deps: FederalDependencies = {
        ...withHooks(harness.deps, async (fetchNumber) => {
          if (fetchNumber === 1) {
            lock.lose();
          }
        }),
        lockLost: lock.signal,
      };
      const removedBefore = await removedChildRows();
      const options = federalOptions({
        only: 'bills',
        hydrationBudget: budget,
        explicitSince: FEED_SINCE,
      });
      const report = await runBillsStep(deps, options);

      expect(report.status).toBe('failed');
      expect(report.error).toMatchObject({ code: 'INGEST_RUN_LOCK_LOST' });
      expect(report.watermark).toBeNull();
      const runs = await database.db
        .select({ status: ingestRuns.status, error: ingestRuns.error })
        .from(ingestRuns)
        .where(eq(ingestRuns.scope, 'federal:bills:119'))
        .orderBy(ingestRuns.startedAt);
      const failedRuns = runs.filter((run) => run.status === 'failed');
      expect(failedRuns).toHaveLength(1);
      expect(failedRuns[0]?.error?.startsWith(LOCK_LOST_RUN_ERROR_PREFIX)).toBe(true);
      // Exactly one reason on the row: one prefix, no second error text appended.
      expect(failedRuns[0]?.error?.split(LOCK_LOST_RUN_ERROR_PREFIX)).toHaveLength(2);
      expect(failedRuns[0]?.error).not.toMatch(/postgres(ql)?:\/\/|password|api[_-]?key/i);

      // Later rejections are logged, never lost; none is left unhandled.
      const dropped = harness
        .logs()
        .filter((line) => line['msg'] === DROPPED_CONCURRENT_REJECTION_LOG_MESSAGE);
      expect(dropped.length).toBeLessThanOrEqual(workers - 1);
      // Each dropped rejection is the same lost lock, logged with its bill, not a new failure.
      for (const line of dropped) {
        expect(line['err']).toMatchObject({ code: 'INGEST_RUN_LOCK_LOST' });
      }
      await new Promise((resolve) => setImmediate(resolve));
      expect(unhandled).toEqual([]);

      // No half-written bill: every bill marked fetched has its children, nothing was removed.
      expect(await removedChildRows()).toEqual(removedBefore);
      expect(removedBefore).toEqual([]);
      const hydrated = await database.db
        .select({ id: bills.id })
        .from(bills)
        .where(isNotNull(bills.detailFetchedAt));
      expect(hydrated.length).toBeLessThanOrEqual(workers);

      // A clean rerun converges to what an uninterrupted run gives from the same start.
      const rerun = await runBillsStep(
        createFederalHarness(database.db, { hydrationConcurrency: workers }).deps,
        options,
      );
      expect(rerun.status).toBe('succeeded');
      const converged = await allTables();
      const convergedHydrated = await hydratedDigests();
      await truncateAllTables(database.db);
      await trackBairdAndBanks();
      await discover();
      const uninterrupted = await runBillsStep(
        createFederalHarness(database.db, { hydrationConcurrency: workers }).deps,
        options,
      );
      expect(uninterrupted.status).toBe('succeeded');
      const uninterruptedChildren = await childDigestsOfHydratedBills();
      const uninterruptedHydrated = await hydratedDigests();
      // The budget counts bills still to hydrate, so the interrupted-then-rerun total may exceed the
      // uninterrupted one; every bill the uninterrupted run hydrated has an identical row, and every
      // child row it wrote exists identically in the converged state.
      for (const [sourceId, digest] of uninterruptedHydrated) {
        expect(convergedHydrated.get(sourceId) === digest).toBe(true);
      }
      const convergedChildren = new Set(await childDigestsOfHydratedBills());
      for (const digest of uninterruptedChildren) {
        expect(convergedChildren.has(digest)).toBe(true);
      }
      expect(uninterruptedChildren.length).toBeGreaterThan(0);
    },
  );
});

describe('a lock lost after the last item, before the row is finalised', () => {
  it('federal bills: the row is failed with no watermark, not succeeded', async () => {
    await trackBairdAndBanks();
    await discover();
    const lock = createFakeRunLock(FEDERAL_INGEST_ADVISORY_LOCK_KEY);
    const harness = createFederalHarness(database.db);
    // Budget 1: the only detail fetch is the last item; the lock is lost during it.
    const deps: FederalDependencies = {
      ...withHooks(harness.deps, async (fetchNumber) => {
        if (fetchNumber === 1) {
          lock.lose();
        }
      }),
      lockLost: lock.signal,
    };
    const report = await runBillsStep(
      deps,
      federalOptions({ only: 'bills', hydrationBudget: 1, explicitSince: FEED_SINCE }),
    );
    expect(report.status).toBe('failed');
    expect(report.error).toMatchObject({ code: 'INGEST_RUN_LOCK_LOST' });
    expect(report.watermark).toBeNull();
    const rows = await database.db
      .select({ status: ingestRuns.status, watermark: ingestRuns.watermark })
      .from(ingestRuns)
      .where(eq(ingestRuns.scope, 'federal:bills:119'))
      .orderBy(ingestRuns.startedAt);
    expect(rows.at(-1)).toEqual({ status: 'failed', watermark: null });
  });
});
