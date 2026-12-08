import { billActions, bills, billVersions, ingestRuns, sponsorships, summaries } from '@just-us/db';
import { and, desc, eq, isNotNull } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { findLegislativeSessionId } from '../../common/legislative-sessions.js';
import { collectQaReport } from '../../qa/collect-qa-report.js';
import type { BillKey } from '../bill-types.js';
import {
  billSubresourceUrl,
  billUrl,
  memberLegislationUrl,
  type UpdateWindow,
  updatedBillsUrl,
} from '../congress-gov/congress-gov-urls.js';
import { type BillListItem, billDetailSchema } from '../congress-gov/schemas/bills.js';
import { easternCalendarDate } from '../eastern-time.js';
import { mapHydratedBill } from '../mappers/bill-detail-mapper.js';
import { loadHydratedBill } from '../store/bill-loader.js';
import {
  loadRecordedMembers,
  seedReferenceData,
  snapshotTable,
} from '../testing/federal-database.js';
import {
  FIXED_NOW,
  frozenClockAt,
  readHydrationBundle,
  readJsonFixture,
} from '../testing/federal-fixtures.js';
import {
  createFederalHarness,
  type FederalHarness,
  federalOptions,
} from '../testing/federal-harness.js';
import { useIsolatedTestDatabase } from '../testing/isolated-test-database.js';
import { runBillsStep } from './bills-step.js';
import type { FederalDependencies } from './step-runner.js';

const database = useIsolatedTestDatabase();
const PAGE = { offset: 0, limit: 250 };
const RECORDED_WINDOW = { from: new Date('2026-09-24T00:00:00Z'), to: new Date(FIXED_NOW) };
const key = (type: BillKey['type'], number: number): BillKey => ({ congress: 119, type, number });

async function trackBairdAndBanks(): Promise<void> {
  await seedReferenceData(database.db);
  await loadRecordedMembers(database.db, ['B001307', 'B001299']);
}

/** Pins the bills scope's last watermark so the default --since is the recorded feed window. */
async function setBillsWatermark(watermark: Date): Promise<void> {
  await database.db
    .update(ingestRuns)
    .set({ watermark })
    .where(eq(ingestRuns.scope, 'federal:bills:119'));
}

describe('runBillsStep: discovery (AC2)', () => {
  it('creates partial bills and Indiana sponsorships with roles and dates, fetching cosponsors at discovery', async () => {
    await trackBairdAndBanks();
    const harness = createFederalHarness(database.db);
    const report = await runBillsStep(harness.deps, federalOptions({ only: 'bills' }));
    expect(report).toMatchObject({
      scope: 'federal:bills:119',
      status: 'succeeded',
      since: undefined,
      watermark: new Date(FIXED_NOW),
    });
    expect(report.counts).toMatchObject({
      fetched: 12,
      inserted: 12,
      skipped: 2,
      failed: 0,
      hydrated: 0,
    });
    const rows = await database.db
      .select({
        sourceId: bills.sourceId,
        detailFetchedAt: bills.detailFetchedAt,
        introducedOn: bills.introducedOn,
      })
      .from(bills);
    expect(rows.map((row) => row.sourceId).toSorted()).toEqual([
      '119-hr-10556',
      '119-hr-1266',
      '119-hr-361',
      '119-hr-7194',
      '119-hr-8648',
      '119-hr-9535',
      '119-hr-9663',
      '119-s-2821',
      '119-s-3525',
      '119-s-5451',
      '119-s-942',
      '119-sres-891',
    ]);
    expect(rows.every((row) => row.detailFetchedAt === null)).toBe(true);
    const [cosponsorship] = await database.db
      .select()
      .from(sponsorships)
      .innerJoin(bills, eq(bills.id, sponsorships.billId))
      .where(eq(bills.sourceId, '119-hr-9535'));
    expect(cosponsorship?.sponsorships).toMatchObject({
      role: 'cosponsor',
      isPrimary: false,
      sponsoredOn: '2026-06-30',
      isOriginalCosponsor: true,
      withdrawnOn: null,
      sourceKey: 'cosponsor:B001307:2026-06-30',
    });
    expect(cosponsorship?.bills.introducedOn).toBeNull();
    const [sponsorship] = await database.db
      .select({ role: sponsorships.role, sponsoredOn: sponsorships.sponsoredOn })
      .from(sponsorships)
      .innerJoin(bills, eq(bills.id, sponsorships.billId))
      .where(eq(bills.sourceId, '119-s-5451'));
    expect(sponsorship).toEqual({ role: 'sponsor', sponsoredOn: '2026-09-22' });
    const cosponsorFetches = harness.replay.requestedUrls.filter((href) =>
      href.includes('/cosponsors'),
    );
    expect(cosponsorFetches).toHaveLength(7);
    expect(harness.replay.requestedUrls).toContain(
      memberLegislationUrl('B001299', 'cosponsored', PAGE).href,
    );
    expect(harness.replay.requestedUrls.some((href) => href.includes('/bill/119?'))).toBe(false);
  });

  it('writes nothing on a re-run and does not refetch cosponsors already dated', async () => {
    await trackBairdAndBanks();
    await runBillsStep(createFederalHarness(database.db).deps, federalOptions({ only: 'bills' }));
    await setBillsWatermark(new Date('2026-09-25T00:00:00Z'));
    const before = [
      await snapshotTable(database.db, bills),
      await snapshotTable(database.db, sponsorships),
    ];
    const harness = createFederalHarness(database.db);
    const report = await runBillsStep(harness.deps, federalOptions({ only: 'bills' }));
    expect(report.counts).toMatchObject({ inserted: 0, updated: 0, unchanged: 12, failed: 0 });
    expect(harness.replay.requestedUrls.filter((href) => href.includes('/cosponsors'))).toEqual([]);
    expect([
      await snapshotTable(database.db, bills),
      await snapshotTable(database.db, sponsorships),
    ]).toEqual(before);
  });
});

describe('runBillsStep: hydration (AC2)', () => {
  it('--hydrate 2 hydrates exactly the top two queue entries with detail, actions, versions and CRS summaries', async () => {
    await trackBairdAndBanks();
    const report = await runBillsStep(
      createFederalHarness(database.db).deps,
      federalOptions({ only: 'bills', hydrationBudget: 2 }),
    );
    expect(report.counts).toMatchObject({ hydrated: 2, failed: 0 });
    const hydrated = await database.db
      .select({ sourceId: bills.sourceId })
      .from(bills)
      .where(isNotNull(bills.detailFetchedAt));
    expect(hydrated.map((row) => row.sourceId).toSorted()).toEqual(['119-hr-9663', '119-s-5451']);
    const [s5451] = await database.db.select().from(bills).where(eq(bills.sourceId, '119-s-5451'));
    expect(s5451).toMatchObject({
      detailFetchedAt: new Date(FIXED_NOW),
      sourceUpdatedAt: new Date('2026-09-26T07:48:45Z'),
    });
    const versions = await database.db
      .select({ textUrl: billVersions.textUrl })
      .from(billVersions)
      .where(eq(billVersions.billId, s5451?.id ?? ''));
    expect(versions).toEqual([
      { textUrl: 'https://api.govinfo.gov/packages/BILLS-119s5451is/htm' },
    ]);
    expect(
      await database.db
        .select()
        .from(billActions)
        .where(eq(billActions.billId, s5451?.id ?? '')),
    ).toHaveLength(2);
  });

  it('never overwrites a hydrated bill from discovery', async () => {
    await trackBairdAndBanks();
    await runBillsStep(
      createFederalHarness(database.db).deps,
      federalOptions({ only: 'bills', hydrationBudget: 2 }),
    );
    const [before] = await database.db.select().from(bills).where(eq(bills.sourceId, '119-s-5451'));
    await setBillsWatermark(new Date('2026-09-25T00:00:00Z'));
    await runBillsStep(createFederalHarness(database.db).deps, federalOptions({ only: 'bills' }));
    const [after] = await database.db.select().from(bills).where(eq(bills.sourceId, '119-s-5451'));
    expect(after).toEqual(before);
  });

  it('hydrates CRS summaries as generator crs (feed partials first: S. 3525, S. 942, S. 5451, H.R. 1266)', async () => {
    await trackBairdAndBanks();
    await runBillsStep(createFederalHarness(database.db).deps, federalOptions({ only: 'bills' }));
    const report = await runBillsStep(
      createFederalHarness(database.db).deps,
      federalOptions({
        only: 'bills',
        hydrationBudget: 4,
        explicitSince: new Date('2026-09-24T00:00:00Z'),
      }),
    );
    expect(report.counts).toMatchObject({ hydrated: 4, failed: 0 });
    const crs = await database.db
      .select({
        generator: summaries.generator,
        reviewStatus: summaries.reviewStatus,
        isCurrent: summaries.isCurrent,
      })
      .from(summaries);
    expect(crs).toEqual([
      { generator: 'crs', reviewStatus: 'auto_approved', isCurrent: true },
      { generator: 'crs', reviewStatus: 'auto_approved', isCurrent: true },
    ]);
  });
});

describe('runBillsStep: incremental (AC3)', () => {
  async function initialRunWithHydration(): Promise<void> {
    await trackBairdAndBanks();
    await runBillsStep(
      createFederalHarness(database.db).deps,
      federalOptions({ only: 'bills', hydrationBudget: 2 }),
    );
    await setBillsWatermark(new Date('2026-09-25T00:00:00Z'));
  }

  it('reads the feed from the last watermark minus a day, refreshes tracked hydrated bills, and hydrates feed partials first', async () => {
    await initialRunWithHydration();
    const harness = createFederalHarness(database.db);
    const report = await runBillsStep(
      harness.deps,
      federalOptions({ only: 'bills', hydrationBudget: 1 }),
    );
    expect(report.since).toEqual(new Date('2026-09-24T00:00:00Z'));
    const requested = harness.replay.requestedUrls;
    expect(requested).toContain(updatedBillsUrl(119, RECORDED_WINDOW, PAGE).href);
    // The member lists are always re-listed.
    expect(requested.filter((href) => href.includes('-legislation?'))).toHaveLength(4);
    // S. 5451 is hydrated and in the feed: one detail request, then the short-circuit.
    expect(requested).toContain(billUrl(key('s', 5451)).href);
    expect(requested.some((href) => href.includes('/bill/119/s/5451/'))).toBe(false);
    // The first tracked partial in the feed is hydrated first.
    expect(requested).toContain(billSubresourceUrl(key('s', 3525), 'cosponsors', PAGE).href);
    expect(requested).toContain(billSubresourceUrl(key('s', 3525), 'actions', PAGE).href);
    // Untracked feed items are ignored.
    expect(requested.some((href) => href.includes('/bill/119/s/3257'))).toBe(false);
    expect(report.counts).toMatchObject({ refreshed: 1, hydrated: 1, failed: 0 });
    expect(report.watermark).toEqual(new Date('2026-09-26T11:03:20Z'));
    const [s3525] = await database.db
      .select({ detailFetchedAt: bills.detailFetchedAt })
      .from(bills)
      .where(eq(bills.sourceId, '119-s-3525'));
    expect(s3525?.detailFetchedAt).toEqual(new Date(FIXED_NOW));
  });

  it('lets an explicit --since override the default window', async () => {
    await initialRunWithHydration();
    await setBillsWatermark(new Date('2026-01-01T00:00:00Z'));
    const harness = createFederalHarness(database.db);
    const report = await runBillsStep(
      harness.deps,
      federalOptions({ only: 'bills', explicitSince: new Date('2026-09-24T00:00:00Z') }),
    );
    expect(report.status).toBe('succeeded');
    expect(harness.replay.requestedUrls).toContain(
      updatedBillsUrl(119, RECORDED_WINDOW, PAGE).href,
    );
  });

  it('counts a failed refresh and holds the watermark at its feed date', async () => {
    await trackBairdAndBanks();
    await runBillsStep(createFederalHarness(database.db).deps, federalOptions({ only: 'bills' }));
    // Hydrate H.R. 10556 (listed 2026-09-25 in the feed) as if fetched before its update day ended.
    const harness = createFederalHarness(database.db);
    await runBillsStep(harness.deps, federalOptions({ only: 'bills', hydrationBudget: 0 }));
    await database.db
      .update(bills)
      .set({
        detailFetchedAt: new Date('2026-09-24T12:00:00Z'),
        sourceUpdatedAt: new Date('2026-09-24T12:00:00Z'),
      })
      .where(eq(bills.sourceId, '119-hr-10556'));
    await setBillsWatermark(new Date('2026-09-25T00:00:00Z'));
    const faults = new Map([[billUrl(key('hr', 10556)).href, 500]]);
    const report = await runBillsStep(
      createFederalHarness(database.db, { faults }).deps,
      federalOptions({ only: 'bills' }),
    );
    expect(report.status).toBe('succeeded');
    expect(report.counts).toMatchObject({ failed: 1 });
    expect(report.watermark).toEqual(new Date('2026-09-25T00:00:00Z'));
    const [run] = await database.db
      .select()
      .from(ingestRuns)
      .where(eq(ingestRuns.watermark, new Date('2026-09-25T00:00:00Z')));
    expect(run?.status).toBe('succeeded');
  });

  /**
   * H.R. 5103 hydrated after its action and before its text, with the last successful run's window
   * opening on the action day, and the update feed as the API filters it (by updateDate).
   */
  async function arrangeHr5103Refresh() {
    await seedReferenceData(database.db);
    const legislatorIds = await loadRecordedMembers(database.db, ['B001307', 'B001299']);
    const sessionId = (await findLegislativeSessionId(database.db, 'federal', '119')) ?? '';
    const hr5103 = key('hr', 5103);
    const recordedDetail = await readJsonFixture(billUrl(hr5103), billDetailSchema);
    const detail = recordedDetail.value.bill;
    const feedItem: BillListItem = {
      congress: detail.congress,
      type: detail.type,
      number: detail.number,
      updateDate: easternCalendarDate(new Date(detail.updateDate)),
      updateDateIncludingText: easternCalendarDate(new Date(detail.updateDateIncludingText)),
    };
    expect(feedItem).toMatchObject({
      updateDate: '2026-06-24',
      updateDateIncludingText: '2026-07-30',
    });
    await loadHydratedBill(
      database.db,
      mapHydratedBill(await readHydrationBundle(hr5103), {
        sessionId,
        legislatorIds,
        stateCode: 'IN',
      }),
    );
    // Hydrated after the action and before the text arrived that afternoon: a refresh is due.
    await database.db
      .update(bills)
      .set({
        detailFetchedAt: new Date('2026-07-30T12:00:00Z'),
        sourceUpdatedAt: new Date(detail.updateDate),
      })
      .where(eq(bills.sourceId, '119-hr-5103'));
    // The last successful run: its default window (watermark − 1 day) opens on the action day.
    await database.db.insert(ingestRuns).values({
      source: 'congress_gov',
      scope: 'federal:bills:119',
      since: new Date('2026-06-24T00:00:00Z'),
      startedAt: new Date('2026-06-25T06:00:00Z'),
      finishedAt: new Date('2026-06-25T06:05:00Z'),
      status: 'succeeded',
      watermark: new Date('2026-06-25T00:00:00Z'),
    });
    const feedWindows: UpdateWindow[] = [];
    // The update feed as the API filters it: by updateDate within [from, to].
    const withFeed = (harness: FederalHarness): FederalDependencies => ({
      ...harness.deps,
      congressGov: {
        ...harness.deps.congressGov,
        listUpdatedBills: (_congress, window) => {
          feedWindows.push(window);
          const updatedAt = Date.parse(detail.updateDate);
          const listed = updatedAt >= window.from.getTime() && updatedAt <= window.to.getTime();
          return Promise.resolve({
            items: listed ? [feedItem] : [],
            pages: 1,
            lastMeta: recordedDetail.meta,
          });
        },
      },
    });

    return { hr5103, detail, feedWindows, withFeed };
  }

  it('holds a failed refresh at the feed’s updateDate, so the next run lists the bill again and re-fetches it', async () => {
    // H.R. 5103 as recorded: an action on 2026-06-24, its text on 2026-07-30 (36 days later). The
    // feed selects on updateDate, so a hold at updateDateIncludingText (07-30) would start the next
    // window after the only date the feed lists the bill under, and it would never be retried.
    const { hr5103, detail, feedWindows, withFeed } = await arrangeHr5103Refresh();
    // The steps' clock two days after the hold, within the 7-day cap (M1-08 P1).
    const clock = frozenClockAt('2026-06-26T12:00:00Z');
    const faults = new Map([[billUrl(hr5103).href, 500]]);
    const failing = await runBillsStep(
      withFeed(createFederalHarness(database.db, { faults, clock })),
      federalOptions({ only: 'bills' }),
    );
    expect(failing).toMatchObject({
      status: 'succeeded',
      since: new Date('2026-06-24T00:00:00Z'),
    });
    expect(failing.counts).toMatchObject({ failed: 1, refreshed: 0 });
    expect(failing.counts).not.toHaveProperty('holdsExpired');
    expect(failing.watermark).toEqual(new Date('2026-06-24T00:00:00Z'));

    const healthy = createFederalHarness(database.db, { clock });
    const retried = await runBillsStep(withFeed(healthy), federalOptions({ only: 'bills' }));
    expect(retried.since).toEqual(new Date('2026-06-23T00:00:00Z'));
    expect(feedWindows.map((window) => window.from)).toEqual([
      new Date('2026-06-24T00:00:00Z'),
      new Date('2026-06-23T00:00:00Z'),
    ]);
    expect(healthy.replay.requestedUrls).toContain(billUrl(hr5103).href);
    expect(retried.counts).toMatchObject({ refreshed: 1, failed: 0 });
    const [stored] = await database.db
      .select({ detailFetchedAt: bills.detailFetchedAt, sourceUpdatedAt: bills.sourceUpdatedAt })
      .from(bills)
      .where(eq(bills.sourceId, '119-hr-5103'));
    expect(stored).toEqual({
      detailFetchedAt: new Date(FIXED_NOW),
      sourceUpdatedAt: new Date(detail.updateDateIncludingText),
    });
  });

  it('lets the hold expire after 7 days (P1): the watermark advances, the hold is logged and counted, and --since retries', async () => {
    const { hr5103, withFeed } = await arrangeHr5103Refresh();
    const faults = new Map([[billUrl(hr5103).href, 500]]);
    // The frozen clock (26 Sep) is 94 days after the 24 Jun hold.
    const failing = createFederalHarness(database.db, { faults });
    const report = await runBillsStep(withFeed(failing), federalOptions({ only: 'bills' }));
    expect(report.counts).toMatchObject({
      failed: 1,
      holdsExpired: 1,
      failedByKind: { HTTP_RETRY_EXHAUSTED: 1 },
    });
    // Not held: the watermark reaches the latest date the feed listed (the text, 30 Jul).
    expect(report.watermark).toEqual(new Date('2026-07-30T00:00:00Z'));
    expect(failing.logs()).toContainEqual(
      expect.objectContaining({
        msg: 'watermark hold expired',
        scope: 'federal:bills:119',
        holds: [{ key: '119-hr-5103', at: '2026-06-24T00:00:00.000Z' }],
      }),
    );
    // After a fix, an operator's --since from the hold date lists and refreshes the bill again.
    const healthy = createFederalHarness(database.db);
    const retried = await runBillsStep(
      withFeed(healthy),
      federalOptions({ only: 'bills', explicitSince: new Date('2026-06-24T00:00:00Z') }),
    );
    expect(retried.counts).toMatchObject({ refreshed: 1, failed: 0 });
    expect(healthy.replay.requestedUrls).toContain(billUrl(hr5103).href);
  });

  it('M1-12 §12: an expired hold is not cleared by a later incremental run that only lists the bill (QA still warns)', async () => {
    const { hr5103, withFeed } = await arrangeHr5103Refresh();
    const faults = new Map([[billUrl(hr5103).href, 500]]);
    const expired = await runBillsStep(
      withFeed(createFederalHarness(database.db, { faults })),
      federalOptions({ only: 'bills' }),
    );
    expect(expired.counts).toMatchObject({ holdsExpired: 1 });
    // The next run's window starts the day before the 30 Jul watermark, past the 24 Jun update:
    // the feed no longer lists H.R. 5103, and discovery only lists it (hydrated, nothing new).
    const healthy = createFederalHarness(database.db);
    const next = await runBillsStep(withFeed(healthy), federalOptions({ only: 'bills' }));
    expect(next.status).toBe('succeeded');
    expect(next.since).toEqual(new Date('2026-07-29T00:00:00Z'));
    expect(healthy.replay.requestedUrls).not.toContain(billUrl(hr5103).href);
    expect(next.counts.retriedKeys ?? []).not.toContain('119-hr-5103');
    const rows = await database.db
      .select({ counts: ingestRuns.counts })
      .from(ingestRuns)
      .where(eq(ingestRuns.scope, 'federal:bills:119'))
      .orderBy(desc(ingestRuns.startedAt));
    expect(rows[0]?.counts).toHaveProperty('retriedKeys');
    expect(rows[0]?.counts).not.toMatchObject({
      retriedKeys: expect.arrayContaining(['119-hr-5103']),
    });
    const qa = await collectQaReport({
      db: database.db,
      clock: frozenClockAt(new Date(FIXED_NOW).toISOString()),
    });
    expect(
      qa.runs.find((run) => run.scope === 'federal:bills:119')?.unresolvedExpiredHolds,
    ).toEqual({ count: 1, oldestAt: '2026-06-24T00:00:00.000Z' });
    expect(qa.checks.find((check) => check.id === 'expired-watermark-holds')?.status).toBe('warn');
  });

  it('forces a refresh when a tracked member newly cosponsors a hydrated bill', async () => {
    await seedReferenceData(database.db);
    const legislatorIds = await loadRecordedMembers(database.db, ['B001307', 'S001188']);
    const sessionId = (await findLegislativeSessionId(database.db, 'federal', '119')) ?? '';
    const bundle = await readHydrationBundle(key('hr', 9535));
    await loadHydratedBill(
      database.db,
      mapHydratedBill(bundle, { sessionId, legislatorIds, stateCode: 'IN' }),
    );
    const [hr9535] = await database.db
      .select({ id: bills.id })
      .from(bills)
      .where(eq(bills.sourceId, '119-hr-9535'));
    // As if the hydration predated Stutzman's cosponsorship.
    await database.db
      .update(sponsorships)
      .set({ removedAt: new Date(FIXED_NOW) })
      .where(
        and(
          eq(sponsorships.billId, hr9535?.id ?? ''),
          eq(sponsorships.sourceKey, 'cosponsor:S001188:2026-07-27'),
        ),
      );
    const harness = createFederalHarness(database.db);
    const report = await runBillsStep(
      harness.deps,
      federalOptions({ only: 'bills', explicitSince: new Date('2026-09-24T00:00:00Z') }),
    );
    expect(report.counts).toMatchObject({ refreshed: 1, failed: 0 });
    // Forced: the unchanged updateDateIncludingText does not short-circuit it.
    expect(harness.replay.requestedUrls).toContain(
      billSubresourceUrl(key('hr', 9535), 'cosponsors', PAGE).href,
    );
    const [restored] = await database.db
      .select({ removedAt: sponsorships.removedAt })
      .from(sponsorships)
      .where(
        and(
          eq(sponsorships.billId, hr9535?.id ?? ''),
          eq(sponsorships.sourceKey, 'cosponsor:S001188:2026-07-27'),
        ),
      );
    expect(restored?.removedAt).toBeNull();
  });
});

describe('runBillsStep: preconditions', () => {
  it('fails the step for the current congress when no member is tracked', async () => {
    await seedReferenceData(database.db);
    const report = await runBillsStep(
      createFederalHarness(database.db).deps,
      federalOptions({ only: 'bills' }),
    );
    expect(report).toMatchObject({
      status: 'failed',
      error: { code: 'INGEST_NO_TRACKED_MEMBERS' },
    });
  });
});
