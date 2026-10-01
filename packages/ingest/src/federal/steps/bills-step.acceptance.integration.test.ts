/**
 * Acceptance tests for `runBillsStep` (AC2, AC3, and the implementer's attack list), independent of
 * the implementer's own tests. Where their suite pins one example bill, this file asserts the
 * acceptance criterion as a blanket invariant over everything discovery produced, and adds three
 * scenarios their suite does not cover: the short-circuit when the update feed has nothing tracked, a
 * failing bill during hydration that does not abort the run, and full-run idempotency measured by
 * literal row-id equality (not just unchanged counts).
 *
 * Four of the twelve bills the tracked delegation (Baird, Banks) discovers have no recorded
 * hydration fixture (`hr-7194`, `hr-8648`, `s-2821`, `sres-891`). Rather than depend on the hydration
 * queue's tie-break ordering to avoid them, every full-hydration scenario below substitutes a
 * minimal, valid synthetic detail for exactly those four, so `--hydrate all` is deterministic
 * regardless of which of the twelve the queue would otherwise pick first.
 */
import { billActions, bills, billVersions, ingestRuns, sponsorships, summaries } from '@just-us/db';
import type { HttpResponseMeta } from '@just-us/shared';
import { HttpMissError } from '@just-us/shared';
import { eq, isNull } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { type BillKey, billSourceId } from '../bill-types.js';
import type { CongressGovClient } from '../congress-gov/congress-gov-client.js';
import type { BillDetail } from '../congress-gov/schemas/bills.js';
import {
  loadRecordedMembers,
  seedReferenceData,
  snapshotTable,
} from '../testing/federal-database.js';
import { createFederalHarness, federalOptions } from '../testing/federal-harness.js';
import { useIsolatedTestDatabase } from '../testing/isolated-test-database.js';
import { runBillsStep } from './bills-step.js';

const database = useIsolatedTestDatabase();

async function trackBairdAndBanks(): Promise<void> {
  await seedReferenceData(database.db);
  await loadRecordedMembers(database.db, ['B001307', 'B001299']);
}

const FIXTURELESS_BILL_KEYS: readonly BillKey[] = [
  { congress: 119, type: 'hr', number: 7194 },
  { congress: 119, type: 'hr', number: 8648 },
  { congress: 119, type: 's', number: 2821 },
  { congress: 119, type: 'sres', number: 891 },
];
const FIXTURELESS_SOURCE_IDS: ReadonlySet<string> = new Set(
  FIXTURELESS_BILL_KEYS.map((key) => billSourceId(key)),
);

function syntheticDetailFor(key: BillKey): BillDetail {
  return {
    congress: key.congress,
    type: key.type.toUpperCase(),
    number: String(key.number),
    title: `Synthetic stand-in for ${billSourceId(key)}`,
    introducedDate: '2026-01-01',
    policyArea: null,
    latestAction: null,
    legislationUrl: null,
    sponsors: [],
    cosponsors: null,
    actions: null,
    textVersions: null,
    summaries: null,
    updateDate: '2026-01-01T00:00:00Z',
    updateDateIncludingText: '2026-01-01T00:00:00Z',
  };
}

const DUMMY_META: HttpResponseMeta = {
  endpoint: 'GET https://api.congress.gov/v3/bill/119/synthetic',
  status: 200,
  headers: {},
  fetchedAt: '2026-09-26T12:00:00.000Z',
  bodySha256: null,
  bodyBytes: 0,
  attempts: 1,
  totalDurationMs: 0,
};

/**
 * Wraps a real `getBill` so the four fixture-less discovered bills resolve to a synthetic detail
 * instead of a missing-fixture error, and (optionally) one chosen bill fails instead of resolving.
 */
function withDeterministicHydration(real: CongressGovClient, failing?: BillKey): CongressGovClient {
  const failingSourceId = failing === undefined ? undefined : billSourceId(failing);
  return {
    ...real,
    getBill: async (key) => {
      const sourceId = billSourceId(key);
      if (sourceId === failingSourceId) {
        throw new HttpMissError({
          kind: 'not-found',
          reason: 'status',
          location: null,
          meta: DUMMY_META,
        });
      }
      if (FIXTURELESS_SOURCE_IDS.has(sourceId)) {
        return { value: syntheticDetailFor(key), meta: DUMMY_META };
      }
      return real.getBill(key);
    },
  };
}

async function allSponsorships() {
  return database.db
    .select({
      role: sponsorships.role,
      isPrimary: sponsorships.isPrimary,
      sponsoredOn: sponsorships.sponsoredOn,
      billId: sponsorships.billId,
    })
    .from(sponsorships);
}

describe('runBillsStep: blanket AC2 invariants over every discovered bill (not just one example)', () => {
  it('gives every cosponsorship a sponsored_on date at discovery (fetched at discovery, never left null)', async () => {
    await trackBairdAndBanks();
    const report = await runBillsStep(
      createFederalHarness(database.db).deps,
      federalOptions({ only: 'bills' }),
    );
    expect(report.status).toBe('succeeded');
    const rows = await allSponsorships();
    const cosponsorRows = rows.filter((row) => row.role === 'cosponsor');
    expect(cosponsorRows.length).toBeGreaterThan(0);
    expect(cosponsorRows.every((row) => row.sponsoredOn !== null)).toBe(true);
  });

  it('gives every sponsor row is_primary=true and a sponsored_on equal to its bill’s introduced_on', async () => {
    await trackBairdAndBanks();
    await runBillsStep(createFederalHarness(database.db).deps, federalOptions({ only: 'bills' }));
    const rows = await allSponsorships();
    const sponsorRows = rows.filter((row) => row.role === 'sponsor');
    expect(sponsorRows.length).toBeGreaterThan(0);
    expect(sponsorRows.every((row) => row.isPrimary)).toBe(true);
    for (const row of sponsorRows) {
      const [bill] = await database.db
        .select({ introducedOn: bills.introducedOn })
        .from(bills)
        .where(eq(bills.id, row.billId));
      expect(row.sponsoredOn).toBe(bill?.introducedOn);
    }
  });
});

describe('runBillsStep: the short-circuit when the update feed has nothing tracked', () => {
  it('makes no bill-detail or sub-resource requests off the back of an all-untracked feed', async () => {
    await trackBairdAndBanks();
    // Establish a watermark so the feed step actually runs on the second call.
    await runBillsStep(createFederalHarness(database.db).deps, federalOptions({ only: 'bills' }));
    const harness = createFederalHarness(database.db);
    const noTrackedFeed: CongressGovClient = {
      ...harness.deps.congressGov,
      listUpdatedBills: async () => ({
        items: [],
        pages: 1,
        lastMeta: (await harness.deps.congressGov.listStateMembers(119, 'IN')).lastMeta,
      }),
    };
    const report = await runBillsStep(
      { ...harness.deps, congressGov: noTrackedFeed },
      federalOptions({ only: 'bills', explicitSince: new Date('2026-09-24T00:00:00Z') }),
    );
    expect(report.status).toBe('succeeded');
    expect(report.counts.refreshed).toBe(0);
    expect(harness.replay.requestedUrls.filter((href) => href.includes('/bill/119/')).length).toBe(
      0,
    );
  });
});

describe('runBillsStep: one failing bill during hydration does not abort the run, and is counted', () => {
  it('hydrates every other discovered bill even when one detail request keeps failing', async () => {
    await trackBairdAndBanks();
    const failing: BillKey = { congress: 119, type: 'hr', number: 9663 };
    const harness = createFederalHarness(database.db);
    const report = await runBillsStep(
      {
        ...harness.deps,
        congressGov: withDeterministicHydration(harness.deps.congressGov, failing),
      },
      federalOptions({ only: 'bills', hydrationBudget: Number.POSITIVE_INFINITY }),
    );
    expect(report.status).toBe('succeeded'); // an item failure never fails the step
    expect(report.counts.failed).toBe(1);
    expect(report.counts.hydrated).toBe(11); // 12 discovered, 1 failing
    const [failedBill] = await database.db
      .select({ detailFetchedAt: bills.detailFetchedAt })
      .from(bills)
      .where(eq(bills.sourceId, billSourceId(failing)));
    expect(failedBill?.detailFetchedAt).toBeNull(); // never hydrated, still partial
    const stillPartial = await database.db
      .select({ id: bills.id })
      .from(bills)
      .where(isNull(bills.detailFetchedAt));
    expect(stillPartial).toHaveLength(1); // only the failed one is still partial
  });
});

describe('runBillsStep: idempotency (full discovery + hydration run twice on fixtures)', () => {
  async function snapshotIds() {
    const billIds = (await database.db.select({ id: bills.id }).from(bills)).map((row) => row.id);
    const sponsorshipIds = (
      await database.db.select({ id: sponsorships.id }).from(sponsorships)
    ).map((row) => row.id);
    const actionIds = (await database.db.select({ id: billActions.id }).from(billActions)).map(
      (row) => row.id,
    );
    const versionIds = (await database.db.select({ id: billVersions.id }).from(billVersions)).map(
      (row) => row.id,
    );
    return {
      bills: billIds.toSorted(),
      sponsorships: sponsorshipIds.toSorted(),
      actions: actionIds.toSorted(),
      versions: versionIds.toSorted(),
    };
  }

  it('produces literally the same bill, sponsorship, action and version ids on an identical second run', async () => {
    await trackBairdAndBanks();
    // Pin --since explicitly so both runs see the exact same recorded feed window: idempotency here
    // is about running the *same command* twice, not about watermark chaining (covered elsewhere).
    // `--hydrate all`, with the four fixture-less bills stood in synthetically, hydrates the full
    // discovered set deterministically on both runs.
    const options = federalOptions({
      only: 'bills',
      hydrationBudget: Number.POSITIVE_INFINITY,
      explicitSince: new Date('2026-09-24T00:00:00Z'),
    });
    const firstHarness = createFederalHarness(database.db);
    const first = await runBillsStep(
      {
        ...firstHarness.deps,
        congressGov: withDeterministicHydration(firstHarness.deps.congressGov),
      },
      options,
    );
    expect(first.status).toBe('succeeded');
    expect(first.counts.failed).toBe(0);
    const before = await snapshotIds();
    expect(before.bills.length).toBeGreaterThan(0);

    // A brand-new harness (fresh replay state), same options, same fixtures.
    const secondHarness = createFederalHarness(database.db);
    const second = await runBillsStep(
      {
        ...secondHarness.deps,
        congressGov: withDeterministicHydration(secondHarness.deps.congressGov),
      },
      options,
    );

    expect(second.status).toBe('succeeded');
    expect(second.counts).toMatchObject({ inserted: 0, updated: 0, failed: 0 });
    expect(await snapshotIds()).toEqual(before);
  });
});

describe('runBillsStep: dry-run fidelity', () => {
  const ALL_TABLES = [
    bills,
    sponsorships,
    billActions,
    billVersions,
    summaries,
    ingestRuns,
  ] as const;

  it('leaves every table byte-identical (discovery + full hydration) and writes no ingest_runs row', async () => {
    await trackBairdAndBanks();
    const before = await Promise.all(ALL_TABLES.map((table) => snapshotTable(database.db, table)));

    const dryHarness = createFederalHarness(database.db, { dryRun: true });
    const report = await runBillsStep(
      { ...dryHarness.deps, congressGov: withDeterministicHydration(dryHarness.deps.congressGov) },
      federalOptions({ only: 'bills', dryRun: true, hydrationBudget: Number.POSITIVE_INFINITY }),
    );

    expect(report.status).toBe('succeeded');
    // The dry-run writer still answers realistic counts from the (untouched) stored state.
    expect(report.counts.inserted).toBeGreaterThan(0);
    expect(await Promise.all(ALL_TABLES.map((table) => snapshotTable(database.db, table)))).toEqual(
      before,
    );
  });
});
