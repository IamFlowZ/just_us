/**
 * Bills-step policies settled by M1-08: withdrawn cosponsorships count as known pairs (P2), and a
 * cosponsorship discovered before `/cosponsors` lists it moves from `:undated` to its dated key
 * exactly once (the 3-run test of the M1-04 review).
 */
import { bills, ingestRuns, sponsorships } from '@just-us/db';
import { and, eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { findLegislativeSessionId } from '../../common/legislative-sessions.js';
import type { BillKey } from '../bill-types.js';
import {
  billSubresourceUrl,
  billUrl,
  memberLegislationUrl,
} from '../congress-gov/congress-gov-urls.js';
import { mapHydratedBill } from '../mappers/bill-detail-mapper.js';
import { loadHydratedBill } from '../store/bill-loader.js';
import { loadRecordedMembers, seedReferenceData } from '../testing/federal-database.js';
import { readFixtureJson, readHydrationBundle } from '../testing/federal-fixtures.js';
import { createFederalHarness, federalOptions } from '../testing/federal-harness.js';
import { useIsolatedTestDatabase } from '../testing/isolated-test-database.js';
import { runBillsStep } from './bills-step.js';
import type { FederalDependencies } from './step-runner.js';

const database = useIsolatedTestDatabase();
const PAGE = { offset: 0, limit: 250 };
const HR9535: BillKey = { congress: 119, type: 'hr', number: 9535 };

/** The recorded H.R. 9535 listing from Baird's cosponsored list (a real listing item). */
async function recordedHr9535Listing(): Promise<unknown> {
  const page = (await readFixtureJson(memberLegislationUrl('B001307', 'cosponsored', PAGE))) as {
    readonly cosponsoredLegislation: readonly {
      readonly type?: string;
      readonly number?: string;
    }[];
  };
  const listing = page.cosponsoredLegislation.find(
    (item) => item.type === 'HR' && item.number === '9535',
  );
  if (listing === undefined) {
    throw new Error("H.R. 9535 is on Baird's recorded cosponsored list");
  }
  return listing;
}

describe('withdrawn cosponsorships are known pairs (P2)', () => {
  it('a member whose list still shows a withdrawn hydrated bill forces no refresh', async () => {
    await seedReferenceData(database.db);
    const legislatorIds = await loadRecordedMembers(database.db, ['M001233']);
    const sessionId = (await findLegislativeSessionId(database.db, 'federal', '119')) ?? '';
    // Hydrated H.R. 9535 carries Messmer's cosponsorship, withdrawn on 2026-07-22.
    await loadHydratedBill(
      database.db,
      mapHydratedBill(await readHydrationBundle(HR9535), {
        sessionId,
        legislatorIds,
        stateCode: 'IN',
      }),
    );
    const [withdrawn] = await database.db
      .select({ withdrawnOn: sponsorships.withdrawnOn, removedAt: sponsorships.removedAt })
      .from(sponsorships)
      .where(eq(sponsorships.sourceKey, 'cosponsor:M001233:2026-06-30'));
    expect(withdrawn).toEqual({ withdrawnOn: '2026-07-22', removedAt: null });
    const before = await database.db.select().from(sponsorships);

    // Derived input: Messmer's cosponsored list still shows the bill (as congress.gov keeps it).
    const listing = await recordedHr9535Listing();
    const harness = createFederalHarness(database.db);
    const deps: FederalDependencies = {
      ...harness.deps,
      congressGov: {
        ...harness.deps.congressGov,
        listMemberLegislation: async (bioguideId, relation) => {
          const recorded = await harness.deps.congressGov.listMemberLegislation(
            bioguideId,
            relation,
          );
          return relation === 'cosponsored'
            ? { ...recorded, items: [listing as (typeof recorded.items)[number]] }
            : { ...recorded, items: [] };
        },
      },
    };
    const report = await runBillsStep(deps, federalOptions({ only: 'bills' }));

    expect(report.status).toBe('succeeded');
    expect(report.counts).toMatchObject({ unchanged: 1, refreshed: 0, failed: 0 });
    expect(harness.replay.requestedUrls).not.toContain(billUrl(HR9535).href);
    expect(harness.replay.requestedUrls).not.toContain(
      billSubresourceUrl(HR9535, 'cosponsors', PAGE).href,
    );
    expect(await database.db.select().from(sponsorships)).toEqual(before);
  });
});

describe('an :undated cosponsorship becomes dated exactly once (3 runs)', () => {
  /** The recorded H.R. 9535 /cosponsors page without Baird's entry (he is not listed yet). */
  async function cosponsorsWithoutBaird(): Promise<() => Response> {
    const page = (await readFixtureJson(billSubresourceUrl(HR9535, 'cosponsors', PAGE))) as {
      readonly cosponsors: readonly { readonly bioguideId: string }[];
      readonly pagination: Readonly<Record<string, unknown>>;
    };
    const cosponsors = page.cosponsors.filter((entry) => entry.bioguideId !== 'B001307');
    const body = JSON.stringify({
      ...page,
      cosponsors,
      pagination: {
        ...page.pagination,
        count: cosponsors.length,
        countIncludingWithdrawnCosponsors: cosponsors.length,
      },
    });
    return () =>
      new Response(body, { status: 200, headers: { 'content-type': 'application/json' } });
  }

  async function baird9535Rows() {
    return database.db
      .select({
        id: sponsorships.id,
        sourceKey: sponsorships.sourceKey,
        sponsoredOn: sponsorships.sponsoredOn,
        removedAt: sponsorships.removedAt,
      })
      .from(sponsorships)
      .innerJoin(bills, eq(bills.id, sponsorships.billId))
      .where(and(eq(bills.sourceId, '119-hr-9535'), eq(sponsorships.legislatorId, bairdId)))
      .orderBy(sponsorships.sourceKey);
  }

  let bairdId = '';

  it('run 1 writes :undated, run 2 marks it removed and inserts the dated row, run 3 is a no-op', async () => {
    await seedReferenceData(database.db);
    bairdId = (await loadRecordedMembers(database.db, ['B001307'])).get('B001307') ?? '';
    const cosponsorsUrl = billSubresourceUrl(HR9535, 'cosponsors', PAGE).href;

    // Run 1: /cosponsors does not list Baird yet.
    const first = createFederalHarness(database.db, {
      routes: new Map([[cosponsorsUrl, await cosponsorsWithoutBaird()]]),
    });
    const run1 = await runBillsStep(first.deps, federalOptions({ only: 'bills' }));
    expect(run1.status).toBe('succeeded');
    expect(first.replay.requestedUrls).toContain(cosponsorsUrl);
    expect(await baird9535Rows()).toEqual([
      expect.objectContaining({
        sourceKey: 'cosponsor:B001307:undated',
        sponsoredOn: null,
        removedAt: null,
      }),
    ]);

    // Run 2: the page lists him, dated: the undated row is marked removed, the dated one inserted.
    // The window is the recorded feed's.
    await database.db
      .update(ingestRuns)
      .set({ watermark: new Date('2026-09-25T00:00:00Z') })
      .where(eq(ingestRuns.scope, 'federal:bills:119'));
    const second = createFederalHarness(database.db);
    const run2 = await runBillsStep(second.deps, federalOptions({ only: 'bills' }));
    expect(second.replay.requestedUrls).toContain(cosponsorsUrl);
    expect(run2.counts).toMatchObject({ removed: 1, restored: 0, failed: 0 });
    const afterRun2 = await baird9535Rows();
    expect(afterRun2).toEqual([
      expect.objectContaining({ sourceKey: 'cosponsor:B001307:2026-06-30', removedAt: null }),
      expect.objectContaining({ sourceKey: 'cosponsor:B001307:undated' }),
    ]);
    expect(afterRun2[1]?.removedAt).not.toBeNull();

    // Run 3: dated on the stored row, so no /cosponsors request, nothing removed or restored.
    const third = createFederalHarness(database.db);
    const run3 = await runBillsStep(third.deps, federalOptions({ only: 'bills' }));
    expect(third.replay.requestedUrls).not.toContain(cosponsorsUrl);
    expect(run3.counts).toMatchObject({ removed: 0, restored: 0, inserted: 0, updated: 0 });
    expect(await baird9535Rows()).toEqual(afterRun2);
  });
});
