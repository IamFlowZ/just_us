/**
 * M1-13 U2 (design §4.4, §8.1 AC2): the bills step's refresh and hydration phases at
 * BILL_HYDRATION_CONCURRENCY give the same rows, counts and run row as the sequential loop; the
 * transport breaker still ends the step and lets only the pending bills settle; a re-run through the
 * pool writes nothing. Recorded Congress.gov fixtures, replayed; no network.
 */
import { billActions, bills, billVersions, ingestRuns, sponsorships, summaries } from '@just-us/db';
import { truncateAllTables } from '@just-us/db/testing';
import { eq, isNotNull, isNull } from 'drizzle-orm';
import type { PgTable } from 'drizzle-orm/pg-core';
import { describe, expect, it } from 'vitest';
import { parseBillSourceId } from '../bill-types.js';
import { billUrl } from '../congress-gov/congress-gov-urls.js';
import { loadRecordedMembers, seedReferenceData } from '../testing/federal-database.js';
import { createFederalHarness, federalOptions } from '../testing/federal-harness.js';
import { useIsolatedTestDatabase } from '../testing/isolated-test-database.js';
import { BILL_HYDRATION_CONCURRENCY, runBillsStep } from './bills-step.js';

const database = useIsolatedTestDatabase();
/** The recorded feed window starts here; four tracked partials in it have recorded hydrations. */
const FEED_SINCE = new Date('2026-09-24T00:00:00Z');
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const CHILD_TABLES: readonly PgTable[] = [sponsorships, billActions, billVersions, summaries];

async function trackBairdAndBanks(): Promise<void> {
  await seedReferenceData(database.db);
  await loadRecordedMembers(database.db, ['B001307', 'B001299']);
}

/** A row without its generated ids and timestamps of writing: what two equal loads share. */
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

/** Discovery, then the CRS hydration scenario (`--hydrate 4 --since 2026-09-24`) at `concurrency`. */
async function hydrateScenario(concurrency: number) {
  await trackBairdAndBanks();
  await runBillsStep(
    createFederalHarness(database.db, { hydrationConcurrency: concurrency }).deps,
    federalOptions({ only: 'bills' }),
  );
  const harness = createFederalHarness(database.db, { hydrationConcurrency: concurrency });
  const report = await runBillsStep(
    harness.deps,
    federalOptions({ only: 'bills', hydrationBudget: 4, explicitSince: FEED_SINCE }),
  );
  const tables = await Promise.all([bills, ...CHILD_TABLES].map((table) => stableSnapshot(table)));
  const [run] = await database.db
    .select({
      status: ingestRuns.status,
      since: ingestRuns.since,
      watermark: ingestRuns.watermark,
      counts: ingestRuns.counts,
    })
    .from(ingestRuns)
    .where(eq(ingestRuns.scope, 'federal:bills:119'))
    .orderBy(ingestRuns.startedAt)
    .offset(1);
  return { report, tables, run, requests: harness.replay.requestedUrls };
}

describe('the bills step hydrates four bills at a time (M1-13 U2)', () => {
  it('concurrency 4 gives the same counts, rows and run row as the sequential loop', async () => {
    const sequential = await hydrateScenario(1);
    expect(sequential.report.counts).toMatchObject({ hydrated: 4, failed: 0 });
    await truncateAllTables(database.db);
    const concurrent = await hydrateScenario(BILL_HYDRATION_CONCURRENCY);

    expect(concurrent.report.status).toBe('succeeded');
    expect(concurrent.report.counts).toEqual(sequential.report.counts);
    expect(concurrent.report.watermark).toEqual(sequential.report.watermark);
    expect(concurrent.tables).toEqual(sequential.tables);
    expect(concurrent.run).toEqual(sequential.run);
    // The same requests, in whatever order the workers sent them.
    expect(concurrent.requests.toSorted()).toEqual(sequential.requests.toSorted());
  });

  it('a re-run through the pool refreshes the four bills and writes nothing', async () => {
    await hydrateScenario(BILL_HYDRATION_CONCURRENCY);
    // Make the feed's updateDates later than the last detail fetch, so phase C re-fetches all four.
    await database.db
      .update(bills)
      .set({ detailFetchedAt: new Date('2026-09-20T00:00:00Z') })
      .where(isNotNull(bills.detailFetchedAt));
    const hydratedBefore = await database.db
      .select({ id: bills.id, sourceId: bills.sourceId, updatedAt: bills.updatedAt })
      .from(bills);
    const childrenBefore = await Promise.all(
      CHILD_TABLES.map((table) => database.db.select().from(table)),
    );

    const rerun = await runBillsStep(
      createFederalHarness(database.db, { hydrationConcurrency: BILL_HYDRATION_CONCURRENCY }).deps,
      federalOptions({ only: 'bills', explicitSince: FEED_SINCE }),
    );
    expect(rerun.status).toBe('succeeded');
    // Four refreshes through the pool, each one detail request found unchanged.
    expect(rerun.counts).toMatchObject({
      refreshed: 4,
      inserted: 0,
      updated: 0,
      removed: 0,
      restored: 0,
      failed: 0,
    });
    expect(rerun.counts.unchanged).toBeGreaterThanOrEqual(4);
    const hydratedAfter = await database.db
      .select({ id: bills.id, sourceId: bills.sourceId, updatedAt: bills.updatedAt })
      .from(bills);
    expect(hydratedAfter.toSorted(bySourceId)).toEqual(hydratedBefore.toSorted(bySourceId));
    const childrenAfter = await Promise.all(
      CHILD_TABLES.map((table) => database.db.select().from(table)),
    );
    for (const [index, rows] of childrenAfter.entries()) {
      expect(rows.map((row) => JSON.stringify(row)).toSorted()).toEqual(
        (childrenBefore[index] ?? []).map((row) => JSON.stringify(row)).toSorted(),
      );
    }
  });

  it('the breaker still ends the step: every detail answering 503 stops it after five failures, with at most three settling after', async () => {
    await trackBairdAndBanks();
    await runBillsStep(createFederalHarness(database.db).deps, federalOptions({ only: 'bills' }));
    const partials = await database.db
      .select({ sourceId: bills.sourceId })
      .from(bills)
      .where(isNull(bills.detailFetchedAt));
    expect(partials.length).toBeGreaterThan(10);
    const details = partials.flatMap((partial) => {
      const key = parseBillSourceId(partial.sourceId);
      return key === undefined ? [] : [billUrl(key).href];
    });
    expect(details).toHaveLength(partials.length);
    const harness = createFederalHarness(database.db, {
      faults: new Map(details.map((href) => [href, 503])),
      hydrationConcurrency: BILL_HYDRATION_CONCURRENCY,
    });

    const report = await runBillsStep(
      harness.deps,
      federalOptions({
        only: 'bills',
        hydrationBudget: Number.POSITIVE_INFINITY,
        explicitSince: FEED_SINCE,
      }),
    );
    expect(report.status).toBe('failed');
    expect(report.error?.code).toBe('INGEST_SOURCE_UNAVAILABLE');
    const detailSet = new Set(details);
    const billsAttempted = new Set(
      harness.replay.requestedUrls.filter((href) => detailSet.has(href)),
    );
    // Five consecutive failures trip the breaker; only the (at most three) bills already pending
    // when it tripped settle; nothing new starts.
    expect(billsAttempted.size).toBeGreaterThanOrEqual(5);
    expect(billsAttempted.size).toBeLessThanOrEqual(5 + BILL_HYDRATION_CONCURRENCY - 1);
    expect(report.counts.failed).toBeLessThanOrEqual(5 + BILL_HYDRATION_CONCURRENCY - 1);
  });
});

function bySourceId(
  left: { readonly sourceId: string },
  right: { readonly sourceId: string },
): number {
  return left.sourceId < right.sourceId ? -1 : left.sourceId > right.sourceId ? 1 : 0;
}
