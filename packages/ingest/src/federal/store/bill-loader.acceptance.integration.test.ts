/**
 * Acceptance tests for the CRS current-slot logic in `loadHydratedBill` (AC2, the implementer's
 * attack list: "CRS current-slot logic when an LLM summary row also exists"), independent of the
 * implementer's own tests. `reconcileCrsSummaries` runs inside the bill's transaction on every
 * hydration; once a non-CRS row holds the current slot for a version, a later hydration must never
 * reclaim it, even though the same CRS draft would otherwise rank highest.
 */
import { sponsorships, summaries } from '@just-us/db';
import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import type { BillKey } from '../bill-types.js';
import { mapHydratedBill } from '../mappers/bill-detail-mapper.js';
import { sponsorshipSourceKey } from '../mappers/sponsorship-keys.js';
import { seedReferenceData } from '../testing/federal-database.js';
import { readHydrationBundle } from '../testing/federal-fixtures.js';
import { useIsolatedTestDatabase } from '../testing/isolated-test-database.js';
import { loadHydratedBill } from './bill-loader.js';
import { createDatabaseFederalWriter } from './federal-writer.js';

const database = useIsolatedTestDatabase();
const HR_1266: BillKey = { congress: 119, type: 'hr', number: 1266 };
const HR_9535: BillKey = { congress: 119, type: 'hr', number: 9535 };

describe('loadHydratedBill: the CRS current slot never takes precedence over an LLM or human summary', () => {
  it('leaves the CRS row non-current, and re-hydration does not reclaim the slot or violate the unique index', async () => {
    await seedReferenceData(database.db);
    const writer = createDatabaseFederalWriter(database.db);
    const sessionId = await writer.ensureCongressSession(119);
    const bundle = await readHydrationBundle(HR_1266);
    const record = mapHydratedBill(bundle, {
      sessionId,
      legislatorIds: new Map(),
      stateCode: 'IN',
    });
    expect(record.crsSummaries.length).toBeGreaterThan(0);

    // First hydration: CRS takes the current slot on whichever version(s) it attaches to (nothing
    // else exists yet).
    await loadHydratedBill(database.db, record);
    const afterFirst = await database.db
      .select({
        id: summaries.id,
        billVersionId: summaries.billVersionId,
        isCurrent: summaries.isCurrent,
      })
      .from(summaries);
    const currentCrs = afterFirst.find((row) => row.isCurrent);
    if (currentCrs === undefined) {
      throw new Error('fixture invariant: hr-1266 produced no current CRS summary to test against');
    }
    const versionId = currentCrs.billVersionId;
    if (versionId === null) {
      throw new Error('unreachable: a CRS summary always has a bill_version_id, never a vote_id');
    }

    // M3 (out of scope here) generates and promotes an LLM summary for the same version: it becomes
    // current, and the CRS row it displaces is cleared — exactly the state reconcileCrsSummaries
    // documents as "never taken from".
    await database.db
      .update(summaries)
      .set({ isCurrent: false })
      .where(eq(summaries.id, currentCrs.id));
    await database.db.insert(summaries).values({
      billVersionId: versionId,
      generator: 'llm',
      headline: 'Plain-English summary',
      bodyMarkdown: 'This bill does a thing.',
      structured: { source: 'llm' },
      inputSha256: 'llm-input-hash',
      reviewStatus: 'approved',
      isCurrent: true,
      model: 'claude-sonnet-5',
      promptVersion: '1',
    });

    // Second hydration of the identical, unchanged bundle: the CRS draft would rank highest again,
    // but the slot belongs to the LLM row now.
    await expect(loadHydratedBill(database.db, record)).resolves.toBeDefined();

    const afterSecond = await database.db
      .select({ generator: summaries.generator, isCurrent: summaries.isCurrent })
      .from(summaries)
      .where(eq(summaries.billVersionId, versionId));
    const current = afterSecond.filter((row) => row.isCurrent);
    expect(current).toEqual([{ generator: 'llm', isCurrent: true }]); // exactly one, and it is the LLM's
    expect(
      afterSecond.filter((row) => row.generator === 'crs').every((row) => !row.isCurrent),
    ).toBe(true);
  });
});

describe('loadHydratedBill: soft-delete round trip for sponsorships', () => {
  it('marks a cosponsor removed when they vanish from /cosponsors, then restores the same row when they reappear', async () => {
    await seedReferenceData(database.db);
    const writer = createDatabaseFederalWriter(database.db);
    const sessionId = await writer.ensureCongressSession(119);
    const bundle = await readHydrationBundle(HR_9535);
    const fullRecord = mapHydratedBill(bundle, {
      sessionId,
      legislatorIds: new Map(),
      stateCode: 'IN',
    });
    const cosponsorRow = fullRecord.sponsorships.find((row) => row.role === 'cosponsor');
    if (cosponsorRow === undefined) {
      throw new Error('fixture invariant: hr-9535 has no Indiana cosponsor to test against');
    }

    const first = await loadHydratedBill(database.db, fullRecord);
    expect(first.outcome).not.toBe('unchanged');
    const [original] = await database.db
      .select({ id: sponsorships.id, removedAt: sponsorships.removedAt })
      .from(sponsorships)
      .where(eq(sponsorships.sourceKey, cosponsorRow.sourceKey));
    expect(original?.removedAt).toBeNull();

    // A source correction drops this cosponsor from /cosponsors entirely (distinct from a withdrawal,
    // which keeps the row with withdrawn_on set).
    const withoutThatCosponsor = {
      ...bundle,
      cosponsors: bundle.cosponsors.filter(
        (cosponsor) =>
          sponsorshipSourceKey({
            role: 'cosponsor',
            bioguideId: cosponsor.bioguideId,
            sponsoredOn: cosponsor.sponsorshipDate,
          }) !== cosponsorRow.sourceKey,
      ),
    };
    const mutatedRecord = mapHydratedBill(withoutThatCosponsor, {
      sessionId,
      legislatorIds: new Map(),
      stateCode: 'IN',
    });
    const second = await loadHydratedBill(database.db, mutatedRecord);
    expect(second.removed).toBeGreaterThanOrEqual(1);
    const [afterCorrection] = await database.db
      .select({ id: sponsorships.id, removedAt: sponsorships.removedAt })
      .from(sponsorships)
      .where(eq(sponsorships.sourceKey, cosponsorRow.sourceKey));
    expect(afterCorrection).toMatchObject({ id: original?.id, removedAt: expect.any(Date) });

    // The correction reverts: the cosponsor is back, and the original row is restored in place.
    const third = await loadHydratedBill(database.db, fullRecord);
    expect(third.restored).toBeGreaterThanOrEqual(1);
    const [restored] = await database.db
      .select({ id: sponsorships.id, removedAt: sponsorships.removedAt })
      .from(sponsorships)
      .where(eq(sponsorships.sourceKey, cosponsorRow.sourceKey));
    expect(restored).toEqual({ id: original?.id, removedAt: null });
  });
});
