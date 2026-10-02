import { billActions, bills, billVersions, sponsorships, summaries, votes } from '@just-us/db';
import { and, eq, isNotNull, isNull } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { findLegislativeSessionId } from '../../common/legislative-sessions.js';
import { type BillKey, billSourceId } from '../bill-types.js';
import { mapHydratedBill } from '../mappers/bill-detail-mapper.js';
import {
  type CosponsorDetail,
  groupDiscoveredBills,
  mapPartialBill,
  trackedCosponsorDetails,
} from '../mappers/member-legislation-mapper.js';
import type { TrackedMember } from '../mappers/records.js';
import {
  loadRecordedMembers,
  seedReferenceData,
  snapshotTable,
} from '../testing/federal-database.js';
import {
  FIXED_NOW,
  readHydrationBundle,
  readMemberLegislationList,
} from '../testing/federal-fixtures.js';
import { useIsolatedTestDatabase } from '../testing/isolated-test-database.js';
import { loadHydratedBill, loadPartialBill, touchBillDetailFetchedAt } from './bill-loader.js';
import { createFederalReader, hydratedPairKey } from './federal-reader.js';

const database = useIsolatedTestDatabase();
const HR9535: BillKey = { congress: 119, type: 'hr', number: 9535 };
const HR1: BillKey = { congress: 119, type: 'hr', number: 1 };

async function setUp(): Promise<{
  readonly sessionId: string;
  readonly legislatorIds: ReadonlyMap<string, string>;
  readonly baird: TrackedMember;
}> {
  await seedReferenceData(database.db);
  const legislatorIds = await loadRecordedMembers(database.db, ['B001307', 'S001188', 'B001299']);
  const sessionId = (await findLegislativeSessionId(database.db, 'federal', '119')) ?? '';
  const baird = {
    legislatorId: legislatorIds.get('B001307') ?? '',
    bioguideId: 'B001307',
    displayName: 'James R. Baird',
  };
  return { sessionId, legislatorIds, baird };
}

/** What discovery fetches for a bill's tracked cosponsors (`/cosponsors`, as recorded). */
async function discoveredCosponsorDetails(
  key: BillKey,
): Promise<ReadonlyMap<string, CosponsorDetail>> {
  return trackedCosponsorDetails((await readHydrationBundle(key)).cosponsors, 'IN');
}

async function hydrate(
  key: BillKey,
  sessionId: string,
  legislatorIds: ReadonlyMap<string, string>,
  fetchedAt = FIXED_NOW,
) {
  const bundle = await readHydrationBundle(key);
  const record = mapHydratedBill(
    {
      ...bundle,
      detail: {
        ...bundle.detail,
        meta: { ...bundle.detail.meta, fetchedAt: new Date(fetchedAt).toISOString() },
      },
    },
    { sessionId, legislatorIds, stateCode: 'IN' },
  );
  return { record, result: await loadHydratedBill(database.db, record) };
}

describe('loadPartialBill', () => {
  it('creates a partial row with Indiana sponsorships, then writes nothing on an identical reload', async () => {
    const { sessionId, baird } = await setUp();
    const discovery = groupDiscoveredBills(
      [await readMemberLegislationList(baird, 'sponsored')],
      119,
    );
    const [first] = discovery.bills;
    if (first === undefined) {
      throw new Error('nothing discovered');
    }
    const record = mapPartialBill(first, { sessionId, cosponsorDetails: new Map() });
    expect(await loadPartialBill(database.db, record, undefined)).toEqual({
      outcome: 'inserted',
      removed: 0,
      restored: 0,
    });
    const [row] = await database.db
      .select()
      .from(bills)
      .where(eq(bills.sourceId, record.bill.sourceId));
    expect(row).toMatchObject({
      detailFetchedAt: null,
      title: record.bill.title,
      sourceUpdatedAt: null,
    });
    expect(
      await database.db
        .select({ sourceKey: sponsorships.sourceKey, role: sponsorships.role })
        .from(sponsorships),
    ).toEqual([{ sourceKey: 'sponsor:B001307', role: 'sponsor' }]);
    const before = {
      bills: await snapshotTable(database.db, bills),
      sponsorships: await snapshotTable(database.db, sponsorships),
    };
    const stored = (await createFederalReader(database.db).storedBills(sessionId)).get(
      record.bill.sourceId,
    );
    expect(await loadPartialBill(database.db, record, stored)).toEqual({
      outcome: 'unchanged',
      removed: 0,
      restored: 0,
    });
    // Without the snapshot the database skips the unchanged rows itself.
    expect((await loadPartialBill(database.db, record, undefined)).outcome).toBe('unchanged');
    expect({
      bills: await snapshotTable(database.db, bills),
      sponsorships: await snapshotTable(database.db, sponsorships),
    }).toEqual(before);
  });

  it('marks a cosponsorship that left the lists removed, and restores it in place', async () => {
    const { sessionId, legislatorIds, baird } = await setUp();
    const stutzman = {
      legislatorId: legislatorIds.get('S001188') ?? '',
      bioguideId: 'S001188',
      displayName: 'Marlin A. Stutzman',
    };
    const lists = [
      await readMemberLegislationList(baird, 'cosponsored'),
      await readMemberLegislationList(stutzman, 'cosponsored'),
    ];
    const bill = groupDiscoveredBills(lists, 119).bills.find(
      (candidate) => candidate.key.number === 9535,
    );
    if (bill === undefined) {
      throw new Error('H.R. 9535 not discovered');
    }
    const cosponsorDetails = await discoveredCosponsorDetails(HR9535);
    await loadPartialBill(
      database.db,
      mapPartialBill(bill, { sessionId, cosponsorDetails }),
      undefined,
    );
    const withoutStutzman = {
      ...bill,
      pairs: bill.pairs.filter((pair) => pair.member.bioguideId !== 'S001188'),
    };
    expect(
      await loadPartialBill(
        database.db,
        mapPartialBill(withoutStutzman, { sessionId, cosponsorDetails }),
        undefined,
      ),
    ).toEqual({
      outcome: 'updated',
      removed: 1,
      restored: 0,
    });
    const [removed] = await database.db
      .select()
      .from(sponsorships)
      .where(isNotNull(sponsorships.removedAt));
    expect(removed?.sourceKey).toBe('cosponsor:S001188:2026-07-27');
    expect(
      await loadPartialBill(
        database.db,
        mapPartialBill(bill, { sessionId, cosponsorDetails }),
        undefined,
      ),
    ).toEqual({
      outcome: 'updated',
      removed: 0,
      restored: 1,
    });
    const [back] = await database.db
      .select()
      .from(sponsorships)
      .where(eq(sponsorships.sourceKey, 'cosponsor:S001188:2026-07-27'));
    expect(back).toMatchObject({ id: removed?.id, removedAt: null });
  });
});

describe('loadHydratedBill', () => {
  it('writes the bill and every child set; sponsorship ids survive the partial → hydrated step', async () => {
    const { sessionId, legislatorIds, baird } = await setUp();
    const bill = groupDiscoveredBills(
      [await readMemberLegislationList(baird, 'cosponsored')],
      119,
    ).bills.find((candidate) => candidate.key.number === 9535);
    if (bill === undefined) {
      throw new Error('H.R. 9535 not discovered');
    }
    // Discovery fetched /cosponsors, so the partial row is keyed by the date hydration keys it by.
    await loadPartialBill(
      database.db,
      mapPartialBill(bill, {
        sessionId,
        cosponsorDetails: await discoveredCosponsorDetails(HR9535),
      }),
      undefined,
    );
    const [partialSponsorship] = await database.db.select().from(sponsorships);
    expect(partialSponsorship?.sourceKey).toBe('cosponsor:B001307:2026-06-30');
    const { result } = await hydrate(HR9535, sessionId, legislatorIds);
    expect(result.outcome).toBe('updated');
    const [row] = await database.db.select().from(bills);
    expect(row).toMatchObject({
      sourceId: '119-hr-9535',
      introducedOn: '2026-06-30',
      detailFetchedAt: new Date(FIXED_NOW),
      sourceUpdatedAt: new Date('2026-09-04T08:05:27Z'),
    });
    const liveSponsorships = await database.db
      .select()
      .from(sponsorships)
      .where(isNull(sponsorships.removedAt));
    expect(liveSponsorships.map((sponsorship) => sponsorship.sourceKey).toSorted()).toEqual([
      'cosponsor:B001307:2026-06-30',
      'cosponsor:M001233:2026-06-30',
      'cosponsor:S001188:2026-07-27',
    ]);
    expect(
      liveSponsorships.find(
        (sponsorship) => sponsorship.sourceKey === 'cosponsor:B001307:2026-06-30',
      )?.id,
    ).toBe(partialSponsorship?.id);
    expect(
      liveSponsorships.find(
        (sponsorship) => sponsorship.sourceKey === 'cosponsor:M001233:2026-06-30',
      ),
    ).toMatchObject({
      withdrawnOn: '2026-07-22',
      legislatorId: null,
    });
    expect(await database.db.select().from(billActions)).toHaveLength(3);
    expect(
      await database.db
        .select({ sourceKey: billVersions.sourceKey, textUrl: billVersions.textUrl })
        .from(billVersions),
    ).toEqual([
      { sourceKey: 'ih', textUrl: 'https://api.govinfo.gov/packages/BILLS-119hr9535ih/htm' },
    ]);
    const crs = await database.db.select().from(summaries);
    expect(crs).toHaveLength(1);
    expect(crs[0]).toMatchObject({
      generator: 'crs',
      reviewStatus: 'auto_approved',
      isCurrent: true,
      model: null,
      promptVersion: null,
    });
  });

  it('is id-stable and idempotent on a reload of the same record, including CRS rows', async () => {
    const { sessionId, legislatorIds } = await setUp();
    await hydrate(HR1, sessionId, legislatorIds);
    const tables = [bills, sponsorships, billActions, billVersions, summaries] as const;
    const before = await Promise.all(tables.map((table) => snapshotTable(database.db, table)));
    const { result } = await hydrate(HR1, sessionId, legislatorIds);
    expect(result).toEqual({ outcome: 'unchanged', removed: 0, restored: 0 });
    expect(await Promise.all(tables.map((table) => snapshotTable(database.db, table)))).toEqual(
      before,
    );
    const later = await hydrate(HR1, sessionId, legislatorIds, FIXED_NOW + 3_600_000);
    expect(later.result.outcome).toBe('updated');
    // CRS republished the Introduced text unchanged as 'Reported to House': one row per text and version.
    expect(await database.db.select().from(summaries)).toHaveLength(3);
  });

  it('makes the newest CRS summary per version current; identical texts on one version are one row', async () => {
    const { sessionId, legislatorIds } = await setUp();
    await hydrate(HR1, sessionId, legislatorIds);
    const rows = await database.db
      .select({
        versionKey: billVersions.sourceKey,
        isCurrent: summaries.isCurrent,
        headline: summaries.headline,
      })
      .from(summaries)
      .innerJoin(billVersions, eq(billVersions.id, summaries.billVersionId))
      .orderBy(billVersions.sourceKey, summaries.headline);
    expect(rows).toEqual([
      { versionKey: 'PLAW-119publ21', isCurrent: true, headline: 'Public Law' },
      { versionKey: 'eh', isCurrent: true, headline: 'Passed House' },
      { versionKey: 'rh', isCurrent: true, headline: 'Reported to House' },
    ]);
  });

  it('never takes the current slot from an LLM summary, and keeps a CRS row the source dropped', async () => {
    const { sessionId, legislatorIds } = await setUp();
    await hydrate(HR9535, sessionId, legislatorIds);
    const [version] = await database.db.select({ id: billVersions.id }).from(billVersions);
    const versionId = version?.id ?? '';
    await database.db.update(summaries).set({ isCurrent: false });
    await database.db.insert(summaries).values({
      billVersionId: versionId,
      generator: 'llm',
      headline: 'LLM',
      bodyMarkdown: 'x',
      structured: {},
      inputSha256: 'llm-hash',
      model: 'claude',
      promptVersion: 'v1',
      isCurrent: true,
    });
    await database.db.insert(summaries).values({
      billVersionId: versionId,
      generator: 'crs',
      headline: 'Stale CRS',
      bodyMarkdown: 'x',
      structured: {},
      inputSha256: 'stale',
      isCurrent: false,
    });
    await hydrate(HR9535, sessionId, legislatorIds, FIXED_NOW + 1);
    const rows = await database.db
      .select({
        generator: summaries.generator,
        isCurrent: summaries.isCurrent,
        inputSha256: summaries.inputSha256,
      })
      .from(summaries);
    expect(rows).toHaveLength(3);
    expect(rows.filter((row) => row.isCurrent)).toEqual([
      { generator: 'llm', isCurrent: true, inputSha256: 'llm-hash' },
    ]);
  });

  it('keeps M3 text on an unchanged text_url and resets it when the URL changes', async () => {
    const { sessionId, legislatorIds } = await setUp();
    const { record } = await hydrate(HR9535, sessionId, legislatorIds);
    await database.db
      .update(billVersions)
      .set({ textContent: 'the text', textSha256: 'abc', textFetchedAt: new Date(FIXED_NOW) });
    await hydrate(HR9535, sessionId, legislatorIds, FIXED_NOW + 1);
    expect(
      await database.db.select({ textContent: billVersions.textContent }).from(billVersions),
    ).toEqual([{ textContent: 'the text' }]);
    const moved = {
      ...record,
      bill: { ...record.bill, detailFetchedAt: new Date(FIXED_NOW + 2) },
      versions: record.versions.map((version) => ({
        ...version,
        textUrl: 'https://api.govinfo.gov/packages/BILLS-119hr9535ih/xml',
      })),
    };
    await loadHydratedBill(database.db, moved);
    expect(
      await database.db
        .select({ textContent: billVersions.textContent, textSha256: billVersions.textSha256 })
        .from(billVersions),
    ).toEqual([{ textContent: null, textSha256: null }]);
  });

  it('touches only detail_fetched_at on the short-circuit', async () => {
    const { sessionId, legislatorIds } = await setUp();
    await hydrate(HR9535, sessionId, legislatorIds);
    const [before] = await database.db.select().from(bills);
    await touchBillDetailFetchedAt(database.db, before?.id ?? '', new Date(FIXED_NOW + 60_000));
    const [after] = await database.db.select().from(bills);
    expect(after).toEqual({ ...before, detailFetchedAt: new Date(FIXED_NOW + 60_000) });
  });
});

describe('FederalReader', () => {
  it('reads stored bills, hydrated Indiana pairs and tracked members', async () => {
    const { sessionId, legislatorIds, baird } = await setUp();
    const discovery = groupDiscoveredBills(
      [await readMemberLegislationList(baird, 'sponsored')],
      119,
    );
    for (const bill of discovery.bills) {
      await loadPartialBill(
        database.db,
        mapPartialBill(bill, { sessionId, cosponsorDetails: new Map() }),
        undefined,
      );
    }
    await hydrate(HR9535, sessionId, legislatorIds);
    const reader = createFederalReader(database.db);
    const stored = await reader.storedBills(sessionId);
    expect(stored.get('119-hr-9535')?.partial).toBeNull();
    expect(
      stored.get('119-hr-8648')?.partial?.sponsorships.map((sponsorship) => sponsorship.sourceKey),
    ).toEqual(['sponsor:B001307']);
    // M1-08 P2: a live withdrawn cosponsorship (M001233 withdrew on 2026-07-22) is a known pair, so
    // the member's cosponsored list, which keeps showing the bill, does not force a refresh every
    // run. A rejoin changes the bill's updateDate, and the update feed refreshes it.
    expect([...(await reader.hydratedIndianaPairs(sessionId))].toSorted()).toEqual([
      hydratedPairKey('119-hr-9535', 'cosponsor', 'B001307'),
      hydratedPairKey('119-hr-9535', 'cosponsor', 'M001233'),
      hydratedPairKey('119-hr-9535', 'cosponsor', 'S001188'),
    ]);
    expect((await reader.trackedMembers(119)).map((member) => member.bioguideId)).toEqual([
      'B001299',
      'B001307',
      'S001188',
    ]);
    expect(await reader.trackedMembers(118)).toEqual([]);
    expect(Object.fromEntries(await reader.legislatorIdsByBioguide())).toEqual(
      Object.fromEntries(legislatorIds),
    );
    expect(await reader.findCongressSessionId(119)).toBe(sessionId);
  });

  it('orders hydration candidates: vote-linked, sponsored, cosponsored, then text-missing', async () => {
    const { sessionId, legislatorIds, baird } = await setUp();
    const discovery = groupDiscoveredBills(
      [
        await readMemberLegislationList(baird, 'sponsored'),
        await readMemberLegislationList(baird, 'cosponsored'),
      ],
      119,
    );
    for (const bill of discovery.bills) {
      await loadPartialBill(
        database.db,
        mapPartialBill(bill, { sessionId, cosponsorDetails: new Map() }),
        undefined,
      );
    }
    const [linked] = await database.db
      .select({ id: bills.id })
      .from(bills)
      .where(eq(bills.sourceId, '119-hr-1266'));
    await database.db.insert(votes).values({
      level: 'federal',
      chamber: 'house',
      source: 'congress_gov',
      sourceId: '119-2-999',
      sessionId,
      billId: linked?.id ?? null,
      votedOn: '2026-09-01',
      question: 'On Passage',
      result: 'Passed',
    });
    // A hydrated bill introduced recently with no text yet, last fetched four days ago.
    await hydrate(
      { congress: 119, type: 'hr', number: 10556 },
      sessionId,
      legislatorIds,
      FIXED_NOW - 4 * 86_400_000,
    );
    const reader = createFederalReader(database.db);
    const candidates = await reader.hydrationCandidates({
      sessionId,
      now: new Date(FIXED_NOW),
      limit: 50,
    });
    expect(
      candidates.map((candidate) => `${candidate.tier}:${billSourceId(candidate.key)}`),
    ).toEqual([
      'vote-linked:119-hr-1266',
      'sponsored:119-hr-9663',
      'sponsored:119-hr-8648',
      'sponsored:119-hr-7194',
      'cosponsored:119-hr-9535',
      'cosponsored:119-hr-361',
      'text-missing:119-hr-10556',
    ]);
    expect(
      await reader.hydrationCandidates({ sessionId, now: new Date(FIXED_NOW), limit: 2 }),
    ).toHaveLength(2);
    expect(
      await reader.hydrationCandidates({ sessionId, now: new Date(FIXED_NOW), limit: 0 }),
    ).toEqual([]);
    // Fetched only a day ago: not due for a text re-check yet.
    await database.db
      .update(bills)
      .set({ detailFetchedAt: new Date(FIXED_NOW - 86_400_000) })
      .where(and(eq(bills.sourceId, '119-hr-10556')));
    const later = await reader.hydrationCandidates({
      sessionId,
      now: new Date(FIXED_NOW),
      limit: Number.POSITIVE_INFINITY,
    });
    expect(later.some((candidate) => candidate.tier === 'text-missing')).toBe(false);
  });
});
